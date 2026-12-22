import { describe, expect, test } from "vitest";
import { isReadOnlySql } from "../src/index.ts";

describe("read-only SQL", () => {
  test.each([
    "select 1",
    "SELECT * FROM orders",
    "  select id, total from orders where status = 'delivered'  ",
    "select * from orders;",
    "select * from orders ; ",
    "with big as (select * from orders where total > 1000) select count(*) from big",
    "WITH x AS (SELECT 1) SELECT * FROM x",
    "select * from orders -- newest first\norder by placed_on desc",
    "select /* all of them */ * from orders",
    "select 'drop table orders' as note",
    "select 'it''s; fine' from orders",
    'select "delete" from orders',
    "select `update` from orders",
    "select * from orders where note = 'a -- b'",
    "select * from orders where note = '/* not a comment */'",
    "select updated_at, created_by, do_not_call from customers", // words inside longer names
    "select 1 -- it's fine",
    "select 1 /* don't worry */",
    "select*from orders",
    "select\n1",
    "select(1)",
    "select'a'",
    "/* leading comment */ select 1",
    "-- leading comment\nselect 1",
    "select 1 where price = '$5' or price = '5$'", // one dollar sign at a time is not a dollar quote
    "select $1, $2 from t", // numbered parameters: no closing dollar right after the digits
    "with\tx as (select 1) select * from x",
  ])("read-only: %s", (sql) => {
    expect(isReadOnlySql(sql)).toBe(true);
  });

  test.each([
    ["an insert", "insert into orders values (1)"],
    ["an update", "update orders set total = 0"],
    ["a delete", "DELETE FROM orders"],
    ["a drop", "drop table orders"],
    ["mixed case", "DrOp TaBlE orders"],
    ["nothing", ""],
    ["only spaces", "   \n\t "],
    ["only a comment", "-- select 1"],
    ["only a block comment", "/* select 1 */"],
    ["only a semicolon", ";"],
    ["two statements", "select 1; drop table orders"],
    ["two statements, both selects", "select 1; select 2"],
    ["two trailing semicolons", "select 1;;"],
    ["a statement hidden after a comment", "select 1 -- harmless\n; drop table orders"],
    ["a comment used to glue a keyword", "select 1; /* */ delete from orders"],
    ["a write keyword split by nothing", "select 1 union select 2 into outfile '/tmp/x'"],
    ["select into", "select * into backup from orders"],
    ["select for update (blocked on purpose)", "select * from orders for update"],
    ["a column called do (blocked on purpose)", "select do from orders"],
    ["a CTE that writes", "with gone as (delete from orders returning *) select * from gone"],
    ["a CTE that inserts", "with x as (insert into t values (1) returning id) select * from x"],
    ["explain", "explain select 1"],
    ["a parenthesised select", "(select 1)"],
    ["a leading semicolon", "; select 1"],
    ["call", "select 1 from t where x in (call cleanup())"],
    ["pragma", "pragma table_info(orders)"],
    ["attach", "attach database 'x.db' as x"],
    ["begin", "begin; select 1; commit"],
    ["vacuum", "vacuum"],
    ["exec", "exec sp_who"],
    ["execute", "select 1 where execute"],
    ["copy", "copy orders to '/tmp/x'"],
    ["grant", "grant all on orders to public"],
    ["truncate", "truncate orders"],
    ["merge", "merge into orders using x on (1=1) when matched then update set a = 1"],
    ["lock", "select 1 from t lock in share mode"],
    ["rollback", "rollback"],
    ["alter", "alter table orders add column x int"],
    ["create", "create table x (a int)"],
    ["revoke", "revoke all on orders from public"],
    ["keyword right after a quote", "select 'a'into x"],
    ["keyword between punctuation", "select(1);delete(from)orders"],
    ["keyword after a tab and a newline", "select 1\n\tinto\n\tx"],
    ["select with a different first word", "selects 1"],
    ["show", "show tables"],
    ["a dollar quote", "select $$ ; drop table orders $$"],
    ["a tagged dollar quote", "select $body$ text $body$"],
    ["a dollar quote hiding a quote", "select $$ ' $$ ; drop table orders; select ' $$"],
    ["a dollar quote inside a string (blocked on purpose)", "select '$$'"],
    ["a tagged dollar quote inside a string", "select 'costs $usd$ here'"],
    ["a dollar quote with a digit tag", "select $1$ x $1$"],
    ["any backslash", "select * from files where path = 'C:\\temp'"],
    ["a backslash outside quotes", "select 1 \\ 2"],
    ["a backslash in a comment", "select 1 -- a \\ b"],
    ["a first word that only starts with select", "select_all from t"],
    ["a first word with a digit glued on", "select1"],
    ["a first word with an accented letter glued on", "selecté 1"],
    ["a comment before the first word that leaves nothing else", "/* x */ -- y"],
  ])("not read-only: %s", (_name, sql) => {
    expect(isReadOnlySql(sql)).toBe(false);
  });
});

describe("quotes and comments are read together, the way a database reads them", () => {
  test("the case that changed the contract", () => {
    expect(isReadOnlySql("select '/*' ; drop table orders; select '*/'")).toBe(false);
  });

  test("a comment becomes one space, so it cannot glue two words into one", () => {
    expect(isReadOnlySql("select 1 in/**/to x")).toBe(true); // "in to", not "into"
    expect(isReadOnlySql("select 1 into/**/x")).toBe(false);
    expect(isReadOnlySql("select/**/1")).toBe(true);
    expect(isReadOnlySql("sel/**/ect 1")).toBe(false); // "sel ect"
    expect(isReadOnlySql("select 1--\ninto x")).toBe(false);
  });

  test("a comment marker inside a string does not hide the statement after it", () => {
    expect(isReadOnlySql("select '--'; drop table orders")).toBe(false);
    expect(isReadOnlySql("select '/*'; drop table orders; select '*/'")).toBe(false);
    expect(isReadOnlySql('select "--"; delete from orders')).toBe(false);
  });

  test("a quote inside a comment does not open a string", () => {
    expect(isReadOnlySql("select 1 -- '\n; drop table orders -- '")).toBe(false);
    expect(isReadOnlySql("select 1 /* ' */ ; drop table orders /* ' */")).toBe(false);
  });

  test("a line comment ends at a carriage return too", () => {
    expect(isReadOnlySql("select 1 -- note\r; drop table orders")).toBe(false);
    expect(isReadOnlySql("select 1 -- note\rdelete from orders")).toBe(false);
  });

  test("a quote or block comment that never closes is not read-only", () => {
    expect(isReadOnlySql("select 'abc")).toBe(false);
    expect(isReadOnlySql("select 1 /* open")).toBe(false);
    expect(isReadOnlySql('select "abc')).toBe(false);
    expect(isReadOnlySql("select 'a''")).toBe(false);
  });

  test("an escaped quote does not end the string early", () => {
    expect(isReadOnlySql("select 'a''; drop table orders; --' from t")).toBe(true); // all of it is one string
    expect(isReadOnlySql("select 'a'''; drop table orders; --'")).toBe(false); // the string ended, the drop is real
  });

  test("block comments do not nest, so the stricter reading wins", () => {
    expect(isReadOnlySql("select 1 /* /* */ ; drop table orders -- */")).toBe(false);
  });
});

describe("Unicode", () => {
  test("a keyword typed in full-width letters is caught", () => {
    expect(isReadOnlySql("select 1; ＤＲＯＰ table orders")).toBe(false);
    expect(isReadOnlySql("select ｄｅｌｅｔｅ from orders")).toBe(false);
    expect(isReadOnlySql("select 1 ｉｎｔｏ x")).toBe(false);
  });

  test("a full-width semicolon or quote does not smuggle a statement", () => {
    expect(isReadOnlySql("select 1； drop table orders")).toBe(false);
    expect(isReadOnlySql("select ＇; drop table orders; --＇")).toBe(false);
  });

  test("the first word must be select or with as written, not only after normalising", () => {
    expect(isReadOnlySql("ｓｅｌｅｃｔ 1")).toBe(false);
  });

  test("a letter glued to a keyword does not hide it", () => {
    expect(isReadOnlySql("select 1 from t where édelete")).toBe(false);
    expect(isReadOnlySql("select 1\u00a0into\u00a0x")).toBe(false);
  });
});

describe("known limits, written down so nobody is surprised", () => {
  test("a select that calls a function with side effects passes", () => {
    expect(isReadOnlySql("select pg_terminate_backend(42)")).toBe(true);
  });

  test("backslash-escaped quotes (MySQL) are closed off by refusing every backslash", () => {
    expect(isReadOnlySql("select 'a\\'' ; drop table orders; -- '")).toBe(false);
    expect(isReadOnlySql("select '\\'; drop table orders; -- '")).toBe(false);
  });

  test("MySQL runs the text inside /*! ... */ and treats -- without a space as minus minus; this check reads both as comments", () => {
    expect(isReadOnlySql("select 1 /*! union select 2 */")).toBe(true);
    expect(isReadOnlySql("select 1--1")).toBe(true);
  });
});
