# SQL support

An example first, then everything the parser and binder accept.

## An example

```python
from arcanum import Database

with Database("company.db") as db:
    db.execute_script("""
        CREATE TABLE emp (id INTEGER PRIMARY KEY, name TEXT NOT NULL, dept TEXT, salary REAL, manager_id INTEGER);
        INSERT INTO emp VALUES (1, 'Ada', 'eng', 150, NULL), (2, 'Bob', 'eng', 120, 1),
                               (3, 'Cy', 'ops', 90, 1), (4, 'Di', 'ops', 95, 3);
    """)

    # Top earner per department
    db.execute("""
        SELECT dept, name FROM (
            SELECT dept, name, rank() OVER (PARTITION BY dept ORDER BY salary DESC) AS r FROM emp
        ) AS ranked WHERE r = 1 ORDER BY dept
    """).rows
    # [('eng', 'Ada'), ('ops', 'Di')]

    # Walk the management chain
    db.execute("""
        WITH RECURSIVE chain(id, depth) AS (
            SELECT id, 0 FROM emp WHERE manager_id IS NULL
            UNION ALL
            SELECT e.id, c.depth + 1 FROM emp e JOIN chain c ON e.manager_id = c.id
        )
        SELECT depth, count(*) FROM chain GROUP BY depth ORDER BY depth
    """).rows
    # [(0, 1), (1, 2), (2, 1)]

    # Who manages someone? The correlated EXISTS becomes a single semi join.
    db.execute("CREATE INDEX emp_manager ON emp (manager_id)")
    db.execute("ANALYZE")
    sql = "SELECT name FROM emp e WHERE EXISTS (SELECT 1 FROM emp r WHERE r.manager_id = e.id) AND id < 3"
    db.execute(sql).rows
    # [('Ada',)]
    for (line,) in db.execute("EXPLAIN " + sql).rows:
        print(line)
    # Project name  (est=1)
    #   -> HashJoin SEMI on id = manager_id  (est=1)
    #     -> Filter (id < 3)  (est=2)
    #       -> TableScan emp  (est=4)
    #     -> TableScan emp  (est=4)
```

## SQL support

- `CREATE TABLE` with `PRIMARY KEY`, `NOT NULL`, `UNIQUE`, `DEFAULT`, `CHECK`, `FOREIGN KEY` /
  `REFERENCES` (`ON DELETE NO ACTION | RESTRICT | CASCADE | SET NULL`), named `CONSTRAINT`s, `SERIAL`
  types and `GENERATED { ALWAYS | BY DEFAULT } AS IDENTITY`; `DROP TABLE`, `CREATE [UNIQUE] INDEX`, `DROP INDEX`
- `CREATE TABLE ... [(columns)] AS query [WITH [NO] DATA]` and `SELECT ... INTO table`; `TRUNCATE [TABLE] a, b
  [CASCADE]`, which refuses a table another one references unless that one is emptied too
- `ALTER TABLE`:
  - `ADD` / `DROP COLUMN`, `RENAME [COLUMN]` and `RENAME TO`.
  - `ALTER COLUMN ... SET` / `DROP DEFAULT`, `SET` / `DROP NOT NULL` and `TYPE`.
  - `ADD` / `DROP CONSTRAINT` (`CHECK`, `FOREIGN KEY`, `UNIQUE`).
- `CREATE [OR REPLACE] VIEW` and `DROP VIEW`. Views are read-only and are expanded where they are used.
- `INSERT ... VALUES` / `INSERT ... SELECT` / `INSERT ... DEFAULT VALUES` with `ON CONFLICT [(columns)] DO NOTHING | DO UPDATE SET ...
  [WHERE ...]` (the proposed row as `EXCLUDED`), `UPDATE [... FROM]`, `DELETE [... USING]` (the target may take an
  alias, `UPDATE orders o`); all three with `RETURNING`
- `SELECT` with `DISTINCT`, `DISTINCT ON`, `WHERE`, `GROUP BY`, `HAVING`, `ORDER BY ... NULLS FIRST|LAST`, `LIMIT` and `OFFSET`
  in either order, and the standard `OFFSET n ROWS FETCH { FIRST | NEXT } n ROWS ONLY`
- `INNER`, `LEFT`, `RIGHT`, `FULL` and `CROSS` joins, with `ON` or `USING`
- Scalar, `IN`, `EXISTS`, correlated and `FROM` subqueries; `LATERAL` subqueries and functions in `FROM`
  (`unnest`, `generate_series`, `jsonb_each`, `jsonb_array_elements`, `jsonb_object_keys`,
  `regexp_split_to_table`), with `AS t(a, b)` column names
- `GROUP BY ROLLUP (...)`, `CUBE (...)` and `GROUPING SETS (...)`, with `grouping()`
- `WITH` and `WITH RECURSIVE`
- Window functions `row_number`, `rank`, `dense_rank`, `percent_rank`, `cume_dist`, `ntile`, `lag`, `lead`,
  `first_value`, `last_value`, `nth_value` and every aggregate, with `PARTITION BY`, `ORDER BY` and `ROWS` /
  `RANGE` frames; named windows (`WINDOW w AS (...)`, `OVER w`, `OVER (w ORDER BY ...)`)
- `UNION`, `INTERSECT` and `EXCEPT`, each with or without `ALL`
- Aggregates `count`, `sum`, `avg`, `min`, `max`, `string_agg`, `array_agg`, `jsonb_agg`, `jsonb_object_agg`,
  `bool_and`, `bool_or` and `every`, with
  `DISTINCT`, `ORDER BY` inside the call and `FILTER (WHERE ...)`; the ordered-set aggregates
  `percentile_cont`, `percentile_disc` and `mode() WITHIN GROUP (ORDER BY ...)`
- Dates and times:
  - Typed literals (`DATE '2024-01-31'`, `INTERVAL '7 days'`) and `x::type` casts.
  - `CURRENT_DATE`, `CURRENT_TIMESTAMP` and `now()`, fixed for the whole statement.
  - Arithmetic: date ± days, date − date, timestamp ± interval, timestamp − timestamp, interval × number.
  - `EXTRACT` / `date_part`, `date_trunc`, `age`, `to_char`, `to_date`, `to_timestamp`, `make_date`.
- Text: `length`, `lower`, `upper`, `trim`/`ltrim`/`rtrim`/`btrim`, `replace`, `substr`, `left`, `right`,
  `lpad`/`rpad`, `position`/`strpos`, `split_part`, `initcap`, `repeat`, `reverse`, `starts_with`, `concat`,
  `concat_ws`, `format` (`%s`, `%I`, `%L`, positions and widths), `quote_ident`, `quote_literal`, `md5`,
  `translate`, `chr`/`ascii` and `regexp_replace`.
- Pattern matching: `LIKE` and `ILIKE` (backslash escapes a wildcard, or `ESCAPE 'c'`), and the regular expression operators `~`, `~*`, `!~` and `!~*`.
- Numbers: `abs`, `round`, `trunc`, `ceil`, `floor`, `mod`, `power`, `sqrt`, `exp`, `ln`, `log`, `sign`,
  `pi` and `random`.
- Arrays:
  - Types `INTEGER[]`, `TEXT[]` and so on, written `ARRAY[...]` or `'{...}'`.
  - Subscripts `a[i]`, `= ANY (...)` and `op ALL (...)`, `@>`, `<@`, `&&` and `||`.
  - Functions `array_length`, `cardinality`, `array_append`, `array_prepend`, `array_cat`, `array_remove`,
    `array_position`, `array_to_string` and `string_to_array`.
- JSONB (`JSON` is accepted as the same type):
  - Operators `->`, `->>`, `#>`, `#>>`, `@>`, `<@`, `?`, `?|`, `?&`, `||` and `-`, and subscripts `j['key']`.
  - Functions `to_jsonb`, `jsonb_build_object`, `jsonb_build_array`, `jsonb_set`, `jsonb_typeof`,
    `jsonb_array_length`, `jsonb_extract_path[_text]`, `jsonb_strip_nulls` and `jsonb_pretty`, with
    `json_*` spellings.
- Other: `coalesce`, `ifnull`, `nullif`, `greatest` and `least`; `CASE`, `CAST`, `BETWEEN`, `IN`,
  `IS [NOT] NULL`, `IS [NOT] TRUE / FALSE / UNKNOWN`, `IS [NOT] DISTINCT FROM` and `||`; row values
  compared field by field (`(a, b) = (1, 2)`, `(a, b) < (c, d)`, `(a, b) IN ((1, 2), (3, 4))`).
- `SAVEPOINT`, `ROLLBACK TO SAVEPOINT` and `RELEASE SAVEPOINT`
- `BEGIN [ISOLATION LEVEL READ COMMITTED | REPEATABLE READ | SERIALIZABLE] [READ ONLY | READ WRITE]`,
  `COMMIT`, `ROLLBACK`, `EXPLAIN [ANALYZE]` or `EXPLAIN (ANALYZE, COSTS off, ...)`, `ANALYZE [table]` and
  `VACUUM [FULL] [ANALYZE]` or `VACUUM (FULL, ANALYZE)`

### Semantics

- Types are `INTEGER`, `REAL`, `NUMERIC(p, s)`, `TEXT`, `BOOLEAN`, `DATE`, `TIMESTAMP`, `JSONB` and
  `INTERVAL` and one-dimensional arrays of the scalar types. They are checked before a query runs: comparing a number with text, or storing text
  in an `INTEGER` column, is an error rather than a silent conversion.
- As in PostgreSQL, a text literal takes the type it is compared with or stored into
  (`WHERE day > '2024-01-01'`). `NUMERIC` is exact decimal arithmetic. Timestamps have no time zone and
  are read as UTC.
- `NULL` follows SQL's three-valued logic. It sorts as the largest value, as in PostgreSQL: last in
  ascending order and first in descending order, unless `NULLS FIRST` or `LAST` says otherwise.
- Integer division truncates toward zero; `%` takes integers; dividing by zero and integer overflow are errors.
- `LIKE` is case-sensitive.
- Every statement is atomic, and a committed transaction survives any crash (see
  [durability](internals.md#durability-and-crash-recovery)).
- Constraints behave as in PostgreSQL:
  - A `CHECK` that evaluates to `NULL` passes.
  - Foreign keys are checked at the end of each statement, so rows in one `INSERT` may reference each
    other. A key with a `NULL` in it references nothing.
  - A referenced row that another open transaction is changing makes the statement wait.
  - `DROP TABLE` refuses while another table's foreign key references it, or a view uses it.
  - `ALTER TABLE` rewrites the rows when a column is added, dropped or retyped.
  - Indexes, `CHECK`s, sequences and other tables' foreign keys follow renames.
  - A change that would break a view is refused.
  - Sequences are never rolled back by a transaction. A value taken by a statement that fails is
    handed out again.

Errors point at the exact spot:

```
>>> db.execute("SELECT * FROM users WHERE id = 'one'")
SqlError: line 1, col 30: cannot compare INTEGER with TEXT
```
