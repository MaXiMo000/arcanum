"""A small synchronous event bus.

The engine emits an event for each internal step (a page read, a node split,
a cache eviction) so a UI can animate what the database is doing. With no
subscribers, emitting costs one loop over an empty list.
"""


import contextlib
from collections.abc import Callable, Iterator
from typing import Any

Listener = Callable[[str, dict[str, Any]], None]  # (kind, data)


class EventBus:
    def __init__(self) -> None:
        self._subscribers: list[Listener] = []
        self._muted = 0

    def subscribe(self, fn: Listener) -> Callable[[], None]:
        """Call fn(kind, data) for every event. Returns a function that unsubscribes."""
        self._subscribers.append(fn)
        return lambda: self._subscribers.remove(fn)

    def emit(self, kind: str, **data: Any) -> None:
        if self._muted:
            return
        for fn in self._subscribers:
            fn(kind, data)

    @contextlib.contextmanager
    def muted(self) -> Iterator[None]:
        """Emit nothing inside the block."""
        self._muted += 1
        try:
            yield
        finally:
            self._muted -= 1
