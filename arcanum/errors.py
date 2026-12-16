class ArcanumError(Exception):
    """Base class for every error Arcanum raises on purpose."""

    # Set by execute_script() on the error of the statement that failed: how many statements before it ran
    # (and stay run), and its offset in the script.
    completed: int
    statement_start: int


class SqlError(ArcanumError):
    """A problem with the SQL itself: syntax, unknown names, type mismatches.

    When the position is known, the message starts with its line and column.
    """

    def __init__(self, message: str, sql: str | None = None, pos: int | None = None) -> None:
        self.message = message
        self.sql = sql
        self.pos = pos
        self.line: int | None = None
        self.col: int | None = None
        if sql is not None and pos is not None:
            self.line = sql.count("\n", 0, pos) + 1
            self.col = pos - (sql.rfind("\n", 0, pos) + 1) + 1
            super().__init__(f"line {self.line}, col {self.col}: {message}")
        else:
            super().__init__(message)

    def excerpt(self) -> str:
        """The offending line with a caret under the error position, or "" if unknown."""
        if self.sql is None or self.pos is None:
            return ""
        start = self.sql.rfind("\n", 0, self.pos) + 1
        end = self.sql.find("\n", self.pos)
        line = self.sql[start:] if end < 0 else self.sql[start:end]
        return f"{line}\n{' ' * (self.pos - start)}^"


class ConstraintError(ArcanumError):
    """A write would break a NOT NULL, UNIQUE or PRIMARY KEY rule."""


class ExecutionError(ArcanumError):
    """A query failed while running, for example dividing by zero."""


class LockWaitError(ExecutionError):
    """A write needs a row (or the schema) that another session's open transaction holds.

    PostgreSQL makes the statement wait until that transaction ends. The
    Database API runs one statement at a time, so it fails instead (and can be
    retried); the server parks such a statement and resumes it once `xid`, the
    holding transaction, ends.
    """

    def __init__(self, message: str, xid: int | None = None, what: str | None = None) -> None:
        super().__init__(message)
        self.xid = xid  # the transaction holding what the statement needs
        self.what = what  # what it needs, e.g. "row (id = 1)"


class DeadlockError(ExecutionError):
    """Two transactions wait for each other. As in PostgreSQL, one of them is rolled back."""


class StatementTimeoutError(ExecutionError):
    """A statement ran longer than its time limit and was cancelled ("canceling statement due to statement
    timeout", as PostgreSQL says)."""


class LockTimeoutError(ExecutionError):
    """A statement waited for a lock longer than the lock timeout and was cancelled."""


class SerializationError(ExecutionError):
    """A REPEATABLE READ or SERIALIZABLE transaction tried to change a row that changed after its snapshot
    was taken ("could not serialize access due to concurrent update"), or SERIALIZABLE found read/write
    dependencies no serial order fits. The messages are PostgreSQL's."""
