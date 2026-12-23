"""The engine in a web browser.

Pyodide runs this module in a Web Worker (web/src/engine/worker.ts). The database lives in the browser's
origin private file system, read and written through synchronous access handles the worker opens before
the engine starts. Requests, replies and event batches cross into JavaScript as JSON: the same messages
the server's worker process exchanges over its pipes (server/worker.py).
"""

import json
import os

from js import Object, Uint8Array  # type: ignore[import-not-found]
from pyodide.ffi import to_js  # type: ignore[import-not-found]

from .server.worker import Engine, error_json


def _json(value):
    return json.dumps(value, allow_nan=False, separators=(",", ":"))


def _at(offset):
    options = Object.new()
    options.at = offset
    return options


class OpfsFile:
    """A file in the origin private file system, through its FileSystemSyncAccessHandle."""

    def __init__(self, handle):
        self.handle = handle

    def size(self):
        return int(self.handle.getSize())

    def read(self, offset, size):
        buffer = Uint8Array.new(size)
        count = self.handle.read(buffer, _at(offset))
        return buffer.subarray(0, count).to_bytes()

    def write(self, offset, data):
        self.handle.write(to_js(data), _at(offset))

    def truncate(self, size):
        self.handle.truncate(size)

    def sync(self):
        self.handle.flush()

    def close(self):
        pass  # the handle lives as long as the worker; ending the worker releases it


class OpfsFileSystem:
    """The database's files, by path, as a JavaScript Map of the handles the worker opened."""

    def __init__(self, handles):
        self.handles = handles

    def open(self, path):
        return OpfsFile(self.handles.get(path))

    def remove(self, path):
        # Files cannot be deleted synchronously here. Only the log is ever removed, and an empty log is the
        # same as none.
        file = self.open(path)
        file.truncate(0)
        file.sync()


def start(path, handles, send_events, report, options):
    """The engine on the database at `path`, given its files' handles and the options as JSON. Event batches
    and the crash workload's progress go to the JavaScript functions `send_events` and `report` as JSON."""
    return Engine(path, json.loads(options), lambda batch: send_events(_json(batch)),
                  lambda progress: report(_json(progress)), OpfsFileSystem(handles))


def _power_cut(engine, commits, events):
    """Stop dead `events` engine events after the crash workload's `commits`-th commit: partway into a later
    transaction. os._exit runs no cleanup at all, like a process that is killed; the page then ends the worker.
    The page cannot pull the plug that precisely itself: the worker's messages reach it with a delay."""
    left = {"commits": commits, "events": events}

    def watch(kind, data):
        if left["commits"] > 0:
            if kind == "demo_commit":
                left["commits"] -= 1
            return
        left["events"] -= 1
        if left["events"] <= 0:
            os._exit(1)

    engine.db.events.subscribe(watch)


def handle(engine, request):
    """The reply to one request, both as JSON. A crash workload asks for its power cut with `kill`."""
    message = json.loads(request)
    if "kill" in message:
        _power_cut(engine, **message.pop("kill"))
    reply = engine.handle(message)
    try:
        return _json(reply)
    except ValueError as e:  # a value JSON cannot carry
        return _json({"ok": False, "error": error_json(e)})
