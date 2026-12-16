"""A B+tree mapping byte-string keys to byte-string values, one node per page.

Keys compare as raw bytes; storage.codec makes that match SQL ordering. Leaves
hold the entries and are chained left to right for range scans. An internal
node with children c0..cn and separator keys k1..kn guarantees that every key
under c(i-1) is < k(i) <= every key under c(i).

The root never moves. When it splits, its contents move to two new pages and
the root page becomes their parent, so a tree is identified by its root page
for its whole life.

Node page layout (little-endian):
    u8   kind     1 = leaf, 2 = internal
    u16  count    number of keys
    u32  link     leaf: next leaf page (0 = last leaf); internal: first child
    then `count` entries:
        leaf:     u16 key length, key, u16 value length, value
        internal: u16 key length, key, u32 child to the right of the key
"""

import struct
from bisect import bisect_left, bisect_right
from collections.abc import Iterable, Iterator
from itertools import pairwise
from typing import Any, Self

from .pager import PAGE_SIZE, CorruptDatabaseError, Pager

LEAF, INTERNAL = 1, 2

_NODE = struct.Struct("<BHI")
_U16 = struct.Struct("<H")
_U32 = struct.Struct("<I")

CAPACITY = PAGE_SIZE - _NODE.size
# A split must leave entries on both sides, so one entry may use at most a quarter of a node.
MAX_ENTRY = CAPACITY // 4


def _decode_node(page, data):
    """(leaf, keys, values, children, next leaf) of a node page, as tuples."""
    kind, count, link = _NODE.unpack_from(data)
    if kind not in (LEAF, INTERNAL):
        raise CorruptDatabaseError(f"page {page} is not a B+tree node")
    keys, values, children = [], [], [link]
    pos = _NODE.size
    for _ in range(count):
        (key_len,) = _U16.unpack_from(data, pos)
        keys.append(data[pos + 2:pos + 2 + key_len])
        pos += 2 + key_len
        if kind == LEAF:
            (value_len,) = _U16.unpack_from(data, pos)
            values.append(data[pos + 2:pos + 2 + value_len])
            pos += 2 + value_len
        else:
            children.append(_U32.unpack_from(data, pos)[0])
            pos += 4
    if kind == LEAF:
        return True, tuple(keys), tuple(values), (), link
    return False, tuple(keys), (), tuple(children), 0


class DuplicateKeyError(KeyError):
    pass


class Node:
    __slots__ = ("children", "keys", "leaf", "next_leaf", "page", "values")

    def __init__(self, page: int, leaf: bool, keys: list[bytes] | None = None, values: list[bytes] | None = None,
                 children: list[int] | None = None, next_leaf: int = 0) -> None:
        self.page = page
        self.leaf = leaf
        self.keys = keys if keys is not None else []
        self.values = values if values is not None else []  # leaves only
        self.children = children if children is not None else []  # internal nodes only
        self.next_leaf = next_leaf

    def entry_sizes(self) -> list[int]:
        if self.leaf:
            return [4 + len(k) + len(v) for k, v in zip(self.keys, self.values, strict=True)]
        return [6 + len(k) for k in self.keys]

    def size(self) -> int:
        return _NODE.size + sum(self.entry_sizes())


class BTree:
    def __init__(self, pager: Pager, root: int, max_keys: int | None = None) -> None:
        """Open the tree whose root lives on page `root`.

        max_keys caps the keys per node on top of the page-size limit. Small
        values make splits and merges happen after a handful of inserts, which
        is useful for demos and tests.
        """
        if max_keys is not None and max_keys < 3:
            raise ValueError("max_keys must be at least 3")
        self.pager = pager
        self.root = root
        self.max_keys = max_keys
        self.events = pager.events

    @classmethod
    def create(cls, pager: Pager, max_keys: int | None = None) -> Self:
        tree = cls(pager, pager.allocate(), max_keys)
        tree._store(Node(tree.root, True))
        return tree

    @classmethod
    def bulk_load(cls, pager: Pager, items: Iterable[tuple[bytes, bytes]], max_keys: int | None = None,
                  fill: float = 0.9) -> Self:
        """A new tree holding items, a sorted iterable of (key, value), built bottom up.

        Leaves are packed to `fill` of a page (or to max_keys) in one pass and
        the levels above built over them, so the tree comes out dense: inserting
        the same items one by one splits every leaf in half on the way. Used to
        rewrite a table compactly (VACUUM FULL).
        """
        tree = cls(pager, pager.allocate(), max_keys)  # the root page is taken first: it never moves
        level = tree._pack([Node(0, True, [k], [v]) for k, v in items], fill)
        while len(level) > 1:
            level = tree._pack(level, fill, parents=True)
        top = level[0] if level else Node(tree.root, True)
        if top.page:
            pager.free(top.page)
        top.page = tree.root
        tree._store(top)
        return tree

    def _pack(self, nodes, fill, parents=False):
        """Pack single-entry leaves into full leaves, or a level of nodes under new parents."""
        limit = CAPACITY * fill
        keys_limit = self.max_keys  # a key cap is a demo setting, not a byte budget: fill it
        groups, current, size = [], [], _NODE.size
        for node in nodes:
            entry = 6 + len(node.keys[0]) + (0 if parents else len(node.values[0]))
            if current and (size + entry > limit or (keys_limit is not None and len(current) >= keys_limit + parents)):
                groups.append(current)
                current, size = [], _NODE.size
            current.append(node)
            size += entry
        if current:
            groups.append(current)
        if len(groups) > 1 and len(groups[-1]) * 2 < len(groups[-2]):  # even out a short last group
            both = groups[-2] + groups[-1]
            groups[-2:] = [both[:len(both) // 2], both[len(both) // 2:]]
        out = []
        for group in groups:
            page = self.pager.allocate()
            if parents:
                node = Node(page, False, [self._first_key(c) for c in group[1:]], children=[c.page for c in group])
            else:
                node = Node(page, True, [n.keys[0] for n in group], [n.values[0] for n in group])
            out.append(node)
        if not parents:
            for left, right in pairwise(out):
                left.next_leaf = right.page
        for node in out:
            self._store(node)
        return out

    def _first_key(self, node):
        while not node.leaf:
            node = self._load(node.children[0])
        return node.keys[0]

    # ---- lookups -----------------------------------------------------------

    def get(self, key: bytes) -> bytes | None:
        """Return the value stored under key, or None."""
        node = self._load(self.root)
        while not node.leaf:
            node = self._load(node.children[bisect_right(node.keys, key)])
        i = bisect_left(node.keys, key)
        return node.values[i] if i < len(node.keys) and node.keys[i] == key else None

    def scan(self, lo: bytes | None = None, hi: bytes | None = None, lo_inclusive: bool = True,
             hi_inclusive: bool = False) -> Iterator[tuple[bytes, bytes]]:
        """Yield (key, value) pairs in key order between the optional bounds.

        The tree must not be modified while a scan is running; collect the
        keys first when deleting or updating what a scan finds.
        """
        node = self._load(self.root)
        while not node.leaf:
            node = self._load(node.children[0 if lo is None else bisect_right(node.keys, lo)])
        i = 0 if lo is None else (bisect_left if lo_inclusive else bisect_right)(node.keys, lo)
        while True:
            for key, value in zip(node.keys[i:], node.values[i:], strict=True):
                if hi is not None and (key > hi or (key == hi and not hi_inclusive)):
                    return
                yield key, value
            if not node.next_leaf:
                return
            node, i = self._load(node.next_leaf), 0

    def scan_reverse(self, lo: bytes | None = None, hi: bytes | None = None,
                     hi_inclusive: bool = False) -> Iterator[tuple[bytes, bytes]]:
        """Yield (key, value) pairs in descending key order between the optional bounds (lo inclusive).

        Leaves are only linked forwards, so this walks the tree depth first,
        visiting the children that can hold keys in range from the last to the first.
        """
        stack = [self.root]
        while stack:
            node = self._load(stack.pop())
            if node.leaf:
                for key, value in zip(reversed(node.keys), reversed(node.values), strict=True):
                    if hi is not None and (key > hi or (key == hi and not hi_inclusive)):
                        continue
                    if lo is not None and key < lo:
                        return
                    yield key, value
                continue
            first = 0 if lo is None else bisect_right(node.keys, lo)
            last = len(node.children) - 1 if hi is None else bisect_right(node.keys, hi)
            stack.extend(node.children[first:last + 1])  # popped from the end: the highest child first

    def last_key(self) -> bytes | None:
        """The largest key, or None if the tree is empty."""
        node = self._load(self.root)
        while not node.leaf:
            node = self._load(node.children[-1])
        return node.keys[-1] if node.keys else None

    def drop(self) -> None:
        """Free every page of the tree, including the root. The tree is unusable afterwards."""
        pages = [self.root]
        while pages:
            node = self._load(pages.pop())
            if not node.leaf:
                pages.extend(node.children)
            self.pager.free(node.page)

    # ---- insert ------------------------------------------------------------

    def insert(self, key: bytes, value: bytes, replace: bool = False) -> None:
        """Store value under key. An existing key raises DuplicateKeyError unless replace is true."""
        if 6 + len(key) + len(value) > MAX_ENTRY:
            raise ValueError(f"entry of {len(key) + len(value)} bytes is too large (limit {MAX_ENTRY - 6})")
        split = self._insert(self.root, key, value, replace)
        if split:
            self._grow_root(*split)

    def _insert(self, page, key, value, replace):
        """Insert below page. Returns (separator, new right page) if page split, else None."""
        node = self._load(page)
        if node.leaf:
            i = bisect_left(node.keys, key)
            if i < len(node.keys) and node.keys[i] == key:
                if not replace:
                    raise DuplicateKeyError(key)
                node.values[i] = value
            else:
                node.keys.insert(i, key)
                node.values.insert(i, value)
        else:
            i = bisect_right(node.keys, key)
            split = self._insert(node.children[i], key, value, replace)
            if split is None:
                return None
            separator, right = split
            node.keys.insert(i, separator)
            node.children.insert(i + 1, right)
        if self._fits(node):
            self._store(node)
            return None
        return self._split(node)

    def _split(self, node):
        right = Node(self.pager.allocate(), node.leaf)
        if node.leaf:
            m = self._split_index(node.entry_sizes(), internal=False)
            right.keys, right.values = node.keys[m:], node.values[m:]
            del node.keys[m:], node.values[m:]
            right.next_leaf, node.next_leaf = node.next_leaf, right.page
            separator = right.keys[0]
        else:
            m = self._split_index(node.entry_sizes(), internal=True)
            separator = node.keys[m]
            right.keys, right.children = node.keys[m + 1:], node.children[m + 1:]
            del node.keys[m:], node.children[m + 1:]
        self._store(node)
        self._store(right)
        self.events.emit("node_split", page=node.page, new_page=right.page, leaf=node.leaf, separator=separator)
        return separator, right.page

    def _grow_root(self, separator, right):
        """The root split: move its left half to a new page and make the root their parent."""
        left = self._load(self.root)
        left.page = self.pager.allocate()
        self._store(left)
        self._store(Node(self.root, False, [separator], children=[left.page, right]))
        self.events.emit("root_grow", page=self.root)

    # ---- delete ------------------------------------------------------------

    def delete(self, key: bytes) -> bool:
        """Remove key. Returns False if it was not present."""
        if self._delete(self.root, key) is None:
            return False
        root = self._load(self.root)
        if not root.leaf and not root.keys:
            # The root's children merged into one: pull that child up into the root page.
            child = self._load(root.children[0])
            self.pager.free(child.page)
            child.page = self.root
            self._store(child)
            self.events.emit("root_shrink", page=self.root)
        return True

    def _delete(self, page, key):
        """Delete below page. Returns None if key is absent, else whether page is now underfull."""
        node = self._load(page)
        if node.leaf:
            i = bisect_left(node.keys, key)
            if i == len(node.keys) or node.keys[i] != key:
                return None
            del node.keys[i], node.values[i]
            self._store(node)
            return self._underfull(node)
        i = bisect_right(node.keys, key)
        child_underfull = self._delete(node.children[i], key)
        if not child_underfull:
            return child_underfull  # None (absent) or False (nothing to fix)
        self._rebalance(node, i)
        self._store(node)
        return self._underfull(node)

    def _rebalance(self, parent, i):
        """Fix underfull child i by merging it with a sibling, or by sharing the sibling's entries."""
        s = i if i + 1 < len(parent.children) else i - 1  # merge children s and s + 1
        left, right = self._load(parent.children[s]), self._load(parent.children[s + 1])
        if left.leaf:
            merged = Node(left.page, True, left.keys + right.keys, left.values + right.values,
                          next_leaf=right.next_leaf)
        else:
            merged = Node(left.page, False, [*left.keys, parent.keys[s], *right.keys],
                          children=left.children + right.children)
        if self._fits(merged):
            del parent.keys[s], parent.children[s + 1]
            self.pager.free(right.page)
            self._store(merged)
            self.events.emit("node_merge", page=left.page, removed_page=right.page, leaf=left.leaf)
            return
        keys = merged.keys
        if left.leaf:
            m = self._split_index(merged.entry_sizes(), internal=False)
            left.keys, left.values = keys[:m], merged.values[:m]
            right.keys, right.values = keys[m:], merged.values[m:]
            parent.keys[s] = right.keys[0]
        else:
            m = self._split_index(merged.entry_sizes(), internal=True)
            left.keys, left.children = keys[:m], merged.children[:m + 1]
            right.keys, right.children = keys[m + 1:], merged.children[m + 1:]
            parent.keys[s] = keys[m]
        self._store(left)
        self._store(right)
        self.events.emit("node_redistribute", page=left.page, sibling_page=right.page, leaf=left.leaf)

    # ---- node helpers --------------------------------------------------------

    def _fits(self, node):
        return node.size() <= CAPACITY and (self.max_keys is None or len(node.keys) <= self.max_keys)

    def _underfull(self, node):
        if self.max_keys is not None:
            return len(node.keys) < self.max_keys // 2
        return node.size() < CAPACITY // 3

    def _split_index(self, sizes, internal):
        """Where to cut entries into two halves of about equal bytes.

        Leaf: the left half keeps entries[:m]. Internal: keys[m] moves up to the
        parent, so both sides must keep at least one key.
        """
        n = len(sizes)
        lo, hi = 1, n - 2 if internal else n - 1
        if self.max_keys is not None:
            lo, hi = max(lo, n - self.max_keys - internal), min(hi, self.max_keys)
        total, run = sum(sizes), 0
        for m, size in enumerate(sizes, 1):
            run += size
            if 2 * run >= total:
                return min(max(m, lo), hi)
        return hi

    def dump(self, limit: int | None = None) -> list[dict[str, Any]]:
        """Every node, breadth first, read without touching the cache order, stats or events.

        Returns [{"page", "leaf", "keys", "children", "next"}] with raw keys; at
        most `limit` nodes. Used to draw the tree.
        """
        nodes: list[dict[str, Any]] = []
        queue = [self.root]
        while queue and (limit is None or len(nodes) < limit):
            node = self._parse(queue.pop(0), self.pager.peek)
            nodes.append({"page": node.page, "leaf": node.leaf, "keys": node.keys,
                          "children": [] if node.leaf else node.children, "next": node.next_leaf})
            if not node.leaf:
                queue.extend(node.children)
        return nodes

    def _load(self, page):
        node = self._parse(page, self.pager.read)
        self.events.emit("node_visit", page=page, leaf=node.leaf)
        return node

    def _parse(self, page, read):
        data = read(page)
        cached = self.pager.decoded.get(page)
        if cached is not None and cached[0] is data:
            leaf, keys, values, children, link = cached[1]
        else:
            leaf, keys, values, children, link = _decode_node(page, data)
            self.pager.decoded[page] = (data, (leaf, keys, values, children, link))
        # Callers change nodes in place, so each gets its own lists; copying is far cheaper than decoding.
        if leaf:
            return Node(page, True, list(keys), list(values), next_leaf=link)
        return Node(page, False, list(keys), children=list(children))

    def _store(self, node):
        if node.leaf:
            parts = [_NODE.pack(LEAF, len(node.keys), node.next_leaf)]
            for key, value in zip(node.keys, node.values, strict=True):
                parts += (_U16.pack(len(key)), key, _U16.pack(len(value)), value)
        else:
            parts = [_NODE.pack(INTERNAL, len(node.keys), node.children[0])]
            for key, child in zip(node.keys, node.children[1:], strict=True):
                parts += (_U16.pack(len(key)), key, _U32.pack(child))
        stored = self.pager.write(node.page, b"".join(parts))
        # The node is already decoded: record it, so the next visit skips decoding the bytes just written.
        if node.leaf:
            decoded = (True, tuple(node.keys), tuple(node.values), (), node.next_leaf)
        else:
            decoded = (False, tuple(node.keys), (), tuple(node.children), 0)
        self.pager.decoded[node.page] = (stored, decoded)

    # ---- checking ------------------------------------------------------------

    def verify(self) -> int:
        """Check every structural invariant and return the number of entries.

        Raises CorruptDatabaseError naming the first broken rule. Used by the
        tests and by crash-recovery checks.
        """
        leaves = []

        def expect(ok, message):
            if not ok:
                raise CorruptDatabaseError(message)

        def walk(page, lo, hi, depth):
            node = self._load(page)
            keys = node.keys
            expect(all(a < b for a, b in pairwise(keys)), f"page {page}: keys not strictly increasing")
            expect(all((lo is None or k >= lo) and (hi is None or k < hi) for k in keys),
                   f"page {page}: key outside the range its parent allows")
            expect(self._fits(node), f"page {page}: node is over capacity")
            if node.leaf:
                leaves.append((node, depth))
                return
            expect(len(keys) >= 1, f"page {page}: internal node without keys")
            expect(len(node.children) == len(keys) + 1, f"page {page}: child count does not match keys")
            bounds = [lo, *keys, hi]
            for j, child in enumerate(node.children):
                walk(child, bounds[j], bounds[j + 1], depth + 1)

        walk(self.root, None, None, 0)
        expect(len({depth for _, depth in leaves}) == 1, "leaves are at different depths")
        for (a, _), (b, _) in pairwise(leaves):
            expect(a.next_leaf == b.page, f"leaf {a.page} links to {a.next_leaf}, expected {b.page}")
        expect(leaves[-1][0].next_leaf == 0, "last leaf links to another page")
        return sum(len(node.keys) for node, _ in leaves)
