"""File access behind a small interface.

The pager and write-ahead log only use these operations, so tests can swap in
a file system that simulates power loss (see tests/crashfs.py).

A file system's open() creates a missing file durably, and a file's sync()
returns once its writes are on stable storage.
"""

import contextlib
import os
import sys
from collections import Counter

if sys.platform == "darwin":
    import fcntl

    def _flush(fd):
        """Make every write through `fd` durable. On macOS fsync() only hands writes to the drive, which may keep
        them in a volatile cache; F_FULLFSYNC also flushes that cache."""
        try:
            fcntl.fcntl(fd, fcntl.F_FULLFSYNC)
        except OSError:  # file systems without it (some network mounts) still honour fsync
            os.fsync(fd)
else:
    _flush = os.fsync  # reaches stable storage here


def _sync_directory(path):
    """Make the directory entry of `path` durable: a new file's name lives in its directory, which syncing the
    file does not cover. Skipped where directories cannot be opened (Windows)."""
    try:
        fd = os.open(os.path.dirname(os.path.abspath(path)), os.O_RDONLY)
    except OSError:
        return
    try:
        _flush(fd)
    finally:
        os.close(fd)


class OsFile:
    def __init__(self, path):
        created = not os.path.exists(path)
        # Unbuffered, so size() and reads always see every write.
        self._f = open(path, "w+b" if created else "r+b", buffering=0)
        if created:
            _sync_directory(path)

    def size(self):
        return os.fstat(self._f.fileno()).st_size

    def read(self, offset, size):
        self._f.seek(offset)
        return self._f.read(size)

    def write(self, offset, data):
        self._f.seek(offset)
        view = memoryview(data)
        while view:
            view = view[self._f.write(view):]

    def truncate(self, size):
        self._f.truncate(size)

    def sync(self):
        _flush(self._f.fileno())

    def close(self):
        self._f.close()


class OsFileSystem:
    def open(self, path):
        return OsFile(path)

    def remove(self, path):
        with contextlib.suppress(FileNotFoundError):
            os.remove(path)


class MemFile:
    def __init__(self, fs, path):
        self.fs, self.path = fs, path
        self.data = fs.files.setdefault(path, bytearray())

    def size(self):
        return len(self.data)

    def read(self, offset, size):
        self.fs.count(self.path, "read", size)
        return bytes(self.data[offset:offset + size])

    def write(self, offset, data):
        self.fs.count(self.path, "write", len(data))
        if offset > len(self.data):
            self.data.extend(bytes(offset - len(self.data)))
        self.data[offset:offset + len(data)] = data

    def truncate(self, size):
        del self.data[size:]

    def sync(self):
        self.fs.count(self.path, "sync", 0)

    def close(self):
        pass


class CountingMemFileSystem:
    """Files in memory that count every read, write and sync, to compare how much I/O storage engines do
    on the same workload. Counts are kept per kind of file: "log" (write-ahead logs) and "data"."""

    def __init__(self):
        self.files = {}  # path -> bytearray
        self.io = Counter()

    def open(self, path):
        return MemFile(self, path)

    def remove(self, path):
        self.files.pop(path, None)

    def count(self, path, op, size):
        kind = "log" if path.endswith("wal") else "data"
        self.io[f"{op}s"] += 1
        self.io[f"{op}_bytes"] += size
        self.io[f"{kind}_{op}_bytes"] += size

    def size(self):
        return sum(len(data) for data in self.files.values())
