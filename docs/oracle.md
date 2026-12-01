# Oracle in the SQL workspace

Tandem's SQL workspace has two ways to practise the Oracle SQL taught in class:

- **A real Oracle database**: Oracle Cloud's free Autonomous Database, or any Oracle with ORDS REST-Enabled SQL. It's exactly Oracle, and it needs the internet. In the Windows, Mac and iPad apps.
- **Offline**: the project's SQLite database (`.db` file) understands the common Oracle forms (`DROP … CASCADE CONSTRAINTS`, `TO_DATE`, `SYSDATE`, `DUAL`, `NVL`, `MINUS`, `FETCH FIRST`, `DESC` and more). It's close to Oracle but not the same. It works everywhere and needs no account.

Both are in the **Database** list at the top of the SQL workspace, so switching between them is one choice.

## A free Oracle database (Oracle Cloud Always Free)

This is done once, in a browser.

1. **Sign up** at [oracle.com/cloud/free](https://www.oracle.com/cloud/free/).
   - Oracle asks for a card to check who you are. Always Free resources aren't charged.
   - Pick the **home region** nearest you, for example Singapore from Malaysia. Always Free databases can only be made in the home region.
2. **Create the database**: in the Oracle Cloud console, go to **Oracle Database › Autonomous Database › Create Autonomous Database**.
   - Turn on **Always Free**.
   - Choose **Transaction Processing**.
   - Set the **ADMIN password**: 12 to 30 characters, with upper and lower case letters and a number.
   - Leave network access as **Secure access from everywhere**.
   - Create it. After a minute or two it's **Available**.
3. **Copy its address**: on the database's page, open **Database actions** (for example **SQL**).
   - The page that opens is on the database's ORDS address. Copy the browser's address, at least up to `/ords/`, for example `https://abcd1234-mydb.adb.ap-singapore-1.oraclecloudapps.com/ords/`.
   - The same address is under **Tool configuration › Web access (ORDS)**.
4. **Connect in Tandem**: in the SQL workspace, open the **Database** list › **Connect to Oracle…** (or **Connect to Oracle…** under an empty project's database choices).
   - Paste the address, enter `ADMIN` and the password, then click **Connect**.
   - Tandem tries the connection first and keeps it only when Oracle lets the user in.

### A practice user instead of ADMIN (recommended)

ADMIN can change the whole database. For class work, make your own user. Do this once, in Database Actions › SQL, signed in as ADMIN:

```sql
CREATE USER student IDENTIFIED BY "Choose-A-Passw0rd-123";
GRANT CREATE SESSION, CREATE TABLE, CREATE VIEW, CREATE SEQUENCE,
      CREATE PROCEDURE, CREATE TRIGGER, CREATE SYNONYM TO student;
ALTER USER student QUOTA UNLIMITED ON data;
BEGIN
  ORDS_ADMIN.ENABLE_SCHEMA(p_enabled => TRUE, p_schema => 'STUDENT',
    p_url_mapping_type => 'BASE_PATH', p_url_mapping_pattern => 'student',
    p_auto_rest_auth => TRUE);
END;
/
```

The last block is what lets Tandem reach the user: it "REST-enables" it. Then connect in Tandem with the same address, user `STUDENT` and that password. Tandem uses `…/ords/student/_/sql` for it.

### Good to know

- **Each Run is one Oracle session**, as ORDS works.
  - When every statement succeeds, the run's changes are committed at the end.
  - When one fails, ORDS rolls back the run's changes that weren't committed yet. DDL such as `CREATE TABLE` commits straight away, as always in Oracle.
  - A `COMMIT` or `ROLLBACK` in the script has no effect after the run ends: the next Run is a new session.
- **Errors don't stop the script**, as in SQL Developer. Each statement shows its result or its `ORA-` error with its line, so a script that starts with `DROP TABLE … CASCADE CONSTRAINTS;` works on the first run too.
- **Results**:
  - A query shows up to 1,000 rows.
  - Oracle's own messages (`Table DEPT created.`, `1 row inserted.`, the text of `DESC`) appear under each statement.
  - PL/SQL blocks end with `/` on a line of its own, as in SQL*Plus.
- **The tables on the left** are the user's own tables and views (`USER_TABLES`), with their columns, primary keys and row counts. Clicking a table shows its first 100 rows.
- **A database left unused for 7 days is stopped** by Oracle Cloud. Tandem then says the database didn't answer: start it again on its page in the console, with **More actions › Start**. Oracle may delete an Always Free database that stays stopped for a long time (90 days).
- **The password stays on your device**:
  - **Windows**: encrypted by Windows.
  - **Mac**: a key in the Keychain.
  - **iPad**: the Keychain.

  Tandem's page never gets the password back. The app sends it only to the saved address, and only over https (http only to this computer, for tests). To change or remove a connection, choose it, then click the settings button beside the Database list.
- **Projects on an SSH server**: the Oracle connection stays on your device, and the app sends the SQL from your device, not from the server.

## Offline: Oracle-style SQL on SQLite

With a `.db` file chosen in Database (or the practice database), Tandem rewrites the Oracle-only parts of your SQL before SQLite runs it. Line numbers in errors stay the same.

| You write (Oracle) | Runs as (SQLite) |
| --- | --- |
| `DROP TABLE t CASCADE CONSTRAINTS [PURGE];` | `DROP TABLE t`, with foreign keys not checked for it |
| `DESC t` | the columns of `t`: Name, Null?, Type |
| `SYSDATE`, `SYSTIMESTAMP` | the date and time now (`2024-01-31 14:05:00`) |
| `SELECT … FROM dual` | works: Tandem adds a one-row `DUAL` (not saved in the file) |
| `MINUS` | `EXCEPT` |
| `FETCH FIRST n ROWS ONLY`, `OFFSET m ROWS FETCH NEXT n ROWS ONLY` | `LIMIT n [OFFSET m]` |
| `DATE '2024-01-31'` | `'2024-01-31'` |
| `'15-MAR-2025'`, `'15-MAR-25'` (Oracle's usual date text) | `'2025-03-15'`, so it sorts, compares and formats as a date |
| `EXTRACT(YEAR FROM d)` | the year of `d` |
| `SET …`, `SPOOL`, `PROMPT`, `COLUMN …`, `ALTER SESSION …;`, a `/` line | left out |
| `COMMIT`, `ROLLBACK` | a note: SQLite saved each statement as it ran, so there's nothing to roll back |

Oracle's functions are there too:

- **Dates**: `TO_DATE`, `TO_CHAR` (dates and numbers, with Oracle's format models such as `'DD-MON-YYYY'`, `'fmDay'`, `'HH24:MI'`, `'9,999.99'`), `ADD_MONTHS`, `MONTHS_BETWEEN`, `LAST_DAY`, `TRUNC` (dates and numbers).
- **Text and numbers**: `TO_NUMBER`, `NVL`, `NVL2`, `DECODE`, `MOD`, `INITCAP`, `LPAD`, `RPAD`, `INSTR` (3 and 4 arguments), `SUBSTR` (Oracle's: position 0 counts as 1), `GREATEST` and `LEAST`.

A script that starts by dropping its tables works on the first run too: a `DROP` of a table that isn't there yet shows a grey note ("isn't there yet: nothing to drop"; Oracle reports ORA-00942 there) and the script carries on. Any other error stops the run at that statement.

**Not the same as Oracle**, because SQLite is a different database:

- **PL/SQL needs a real Oracle**: blocks, procedures, triggers with `:NEW`. So do sequences (`seq.NEXTVAL`), `ROWNUM`, `INSERT ALL` and identity columns. Tandem says so, and suggests the SQLite way where there is one.
- **Dates are text** (`'2024-01-31'`). Comparing and sorting them works. Date arithmetic such as `SYSDATE - hire_date` doesn't.
- **No transactions across statements**: each statement is saved to the file as soon as it runs.
- **Types aren't enforced**: SQLite accepts `VARCHAR2(10)` and `NUMBER(8,2)`, but doesn't limit the length or the digits.

For anything graded on Oracle's exact behaviour, run it on the real Oracle database.

## Tests

- **SQL unit tests**: `npm run test:sql`.
  - [src/sql/oracleCompat.test.mjs](../src/sql/oracleCompat.test.mjs): the rewrites, the functions, and a class-style script run twice on SQLite.
  - [src/sql/oracle.test.mjs](../src/sql/oracle.test.mjs): addresses; Oracle's documented ORDS answers read as results; a whole conversation with the ORDS stand-in.
- **The apps**:
  - [packaging/oracle-e2e.cjs](../packaging/oracle-e2e.cjs) runs in the Mac and Windows apps in CI.
  - [ipad/tests/web.cjs](../ipad/tests/web.cjs) runs on the iPad reference server and in the iPad app in the simulator.
  - Both use the shared checks in [packaging/oracle-flow.cjs](../packaging/oracle-flow.cjs) against [packaging/mock-ords.mjs](../packaging/mock-ords.mjs), a stand-in for ORDS: the same addresses, sign-in and JSON, with SQLite underneath.
- **What the stand-in checks**: a wrong password is refused, the page never gets the password, a script's results and errors, the tables, a table's rows, the connection after a reload and after the app restarts, and Remove.
- **Not checked in CI**: a real Oracle Cloud database. CI has no Oracle account, so the stand-in can't show Oracle's exact messages.
