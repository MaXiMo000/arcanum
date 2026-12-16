"""Time common operations on a 20,000-row table: the numbers in docs/testing.md.

    python scripts/benchmark.py

Each operation runs several times on a database file in a temporary directory and the fastest run is
reported, since slower ones mostly measure other processes competing for the machine. Commits wait for the
write-ahead log to reach stable storage (F_FULLFSYNC on macOS).
"""

import platform
import tempfile
import time
from pathlib import Path

from arcanum import Database

ROWS = 20_000
GROUPS = 500  # so a secondary-index lookup on grp finds 40 rows
LOADS = 3
SERIES = "(WITH RECURSIVE s(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM s WHERE n < {}) SELECT n FROM s) AS seq"


def timed(db, sql):
    start = time.perf_counter()
    db.execute(sql)
    return (time.perf_counter() - start) * 1000


def load(path):
    """A new database holding the table; returns it and the milliseconds its one INSERT took."""
    db = Database(path)
    db.execute("CREATE TABLE item (id INTEGER PRIMARY KEY, grp INTEGER, price REAL, label TEXT)")
    ms = timed(db, f"INSERT INTO item SELECT n, n % {GROUPS}, (n * 7919) % 1000 / 10.0, 'item ' || n "
                   f"FROM {SERIES.format(ROWS)}")
    return db, ms


def main():
    with tempfile.TemporaryDirectory() as directory:
        loads = []
        for i in range(LOADS):
            db, ms = load(Path(directory) / f"bench{i}.db")
            loads.append(ms)
            if i < LOADS - 1:
                db.close()
        with db:
            db.execute("CREATE TABLE grp (id INTEGER PRIMARY KEY, name TEXT)")
            db.execute(f"INSERT INTO grp SELECT n - 1, 'group ' || n FROM {SERIES.format(GROUPS)}")
            db.execute("CREATE INDEX item_grp ON item (grp)")
            db.execute("ANALYZE")
            operations = [
                ("Point lookup by primary key", "SELECT * FROM item WHERE id = 12345", 200),
                ("Secondary index lookup (40 rows)", "SELECT * FROM item WHERE grp = 7", 100),
                ("Range scan, 1,000 rows", "SELECT * FROM item WHERE id BETWEEN 5000 AND 5999", 30),
                ("Single-row update, committed", "UPDATE item SET price = price + 1 WHERE id = 777", 30),
                ("Full scan with a filter, 20,000 rows", "SELECT count(*) FROM item WHERE price > 50", 5),
                ("Hash join and GROUP BY, 20,000 x 500 rows",
                 "SELECT g.name, count(*), avg(i.price) FROM item i JOIN grp g ON i.grp = g.id GROUP BY g.name", 5),
                ("ORDER BY, 20,000 rows", "SELECT * FROM item ORDER BY price, id", 5),
            ]
            timings = [(name, min(timed(db, sql) for _ in range(runs))) for name, sql, runs in operations]
    timings.append(("Insert 20,000 rows in one statement", min(loads)))

    print(f"Python {platform.python_version()} on {platform.system()} {platform.machine()}\n")
    print("| Operation | Time |\n|---|---|")
    for name, ms in timings:
        shown = f"{ms / 1000:.1f} s" if ms >= 1000 else f"{ms:.0f} ms" if ms >= 10 else f"{ms:.2g} ms"
        print(f"| {name} | {shown} |")


if __name__ == "__main__":
    main()
