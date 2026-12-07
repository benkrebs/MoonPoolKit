import assert from "node:assert/strict";
import { test } from "node:test";
import { columnCount, compareCells, detectDelimiter, detectLineEnding, formatField, isNumeric, parseClipboardText, parseCsv, serializeCsv, toClipboardText } from "./csv.ts";

const roundTrip = (text: string, delimiter?: string): void => {
  const doc = parseCsv(text, delimiter ? { delimiter } : {});
  assert.equal(serializeCsv(doc), text);
};

test("simple parse", () => {
  const doc = parseCsv("a,b,c\n1,2,3\n");
  assert.deepEqual(doc.rows, [
    ["a", "b", "c"],
    ["1", "2", "3"],
  ]);
  assert.equal(doc.delimiter, ",");
  assert.equal(doc.eol, "\n");
  assert.equal(doc.trailingEol, true);
  assert.equal(doc.bom, false);
  assert.equal(doc.quote, "minimal");
});

test("quotes, escaped quotes and embedded newlines", () => {
  const text = 'name,quote\n"Doe, John","He said ""hi"""\n"multi\nline","x\r\ny"\n';
  const doc = parseCsv(text);
  assert.deepEqual(doc.rows, [
    ["name", "quote"],
    ["Doe, John", 'He said "hi"'],
    ["multi\nline", "x\r\ny"],
  ]);
  assert.equal(doc.eol, "\n");
  roundTrip(text);
});

test("round trips", () => {
  roundTrip("a,b\n1,2");
  roundTrip("a,b\r\n1,2\r\n");
  roundTrip("a;b;c\r\n1;2;3\r\n");
  roundTrip("a\tb\n1\t2\n");
  roundTrip("a|b\n1|2\n");
  roundTrip("a,b\n\n1,2\n");
  roundTrip("a,b,c\n1\n1,2,3,4\n");
  roundTrip("");
  roundTrip("\n");
  roundTrip("single");
  roundTrip("a,,b\n,,\n");
  roundTrip('a,"",b\n"",x,""\n');
  roundTrip("a,b\rc,d\r");
  roundTrip('"x"\n');
});

test("quoting styles are detected and preserved", () => {
  const all = '"a","b"\r\n"1","2"\r\n';
  assert.equal(parseCsv(all).quote, "all");
  roundTrip(all);
  const nonnumeric = '"name",1,2.5\n"x y",3,4\n';
  assert.equal(parseCsv(nonnumeric).quote, "nonnumeric");
  roundTrip(nonnumeric);
  const doc = parseCsv(all);
  doc.rows.push(["new", 'with "q"']);
  assert.equal(serializeCsv(doc), '"a","b"\r\n"1","2"\r\n"new","with ""q"""\r\n');
});

test("header quoted differently from data", () => {
  roundTrip('"id","name"\n1,"Anna"\n2,"Ben"\n');
  roundTrip('id,name,value\n0,"name 0",0\n1,"name 1",1.5\n');
  const doc = parseCsv('id,name\n1,"Anna"\n');
  assert.equal(doc.quote, "nonnumeric");
  const cols = parseCsv('a,b,c\nx,"y",1\nz,"w",2\n');
  assert.equal(cols.quote, "columns");
  cols.rows.push(["q", "r", "3"]);
  assert.equal(serializeCsv(cols), 'a,b,c\nx,"y",1\nz,"w",2\nq,"r",3\n');
  doc.rows.push(["2", "Ben"]);
  assert.equal(serializeCsv(doc), 'id,name\n1,"Anna"\n2,"Ben"\n');
});

test("BOM is detected and written back", () => {
  const text = "\uFEFFa;b\r\n1;2\r\n";
  const doc = parseCsv(text);
  assert.equal(doc.bom, true);
  assert.equal(doc.delimiter, ";");
  assert.equal(doc.eol, "\r\n");
  assert.deepEqual(doc.rows[0], ["a", "b"]);
  roundTrip(text);
});

test("CRLF preserved after edits", () => {
  const doc = parseCsv("a,b\r\n1,2\r\n");
  doc.rows[1] = ["1", "line\r\nbreak"];
  doc.rows.push(["3", "4"]);
  assert.equal(serializeCsv(doc), 'a,b\r\n1,"line\r\nbreak"\r\n3,4\r\n');
});

test("delimiter detection", () => {
  assert.equal(detectDelimiter("a,b,c\n1,2,3"), ",");
  assert.equal(detectDelimiter("a;b;c\n1,5;2,5;3"), ";");
  assert.equal(detectDelimiter("a\tb\n1\t2"), "\t");
  assert.equal(detectDelimiter("a|b|c\n1|2|3"), "|");
  assert.equal(detectDelimiter('"x,y";z\n"1,2";3'), ";");
  assert.equal(detectDelimiter("plain"), ",");
  assert.equal(detectDelimiter("plain", "\t"), "\t");
});

test("line ending detection ignores quoted breaks", () => {
  assert.equal(detectLineEnding('"a\nb",c\r\nd,e'), "\r\n");
  assert.equal(detectLineEnding("a\rb"), "\r");
  assert.equal(detectLineEnding("abc"), "\n");
});

test("explicit delimiter override", () => {
  const doc = parseCsv("a,b;c\n", { delimiter: ";" });
  assert.deepEqual(doc.rows, [["a,b", "c"]]);
  doc.rows.push(["x;y", "z"]);
  assert.equal(serializeCsv(doc), 'a,b;c\n"x;y";z\n');
});

test("field formatting", () => {
  assert.equal(formatField("a,b", ","), '"a,b"');
  assert.equal(formatField('q"', ","), '"q"""');
  assert.equal(formatField("x", ",", "all"), '"x"');
  assert.equal(formatField("12", ",", "nonnumeric"), "12");
  assert.equal(formatField("ab", ",", "nonnumeric"), '"ab"');
  assert.equal(formatField("", ",", "minimal", true), '""');
});

test("clipboard", () => {
  const rows = [
    ["a", "b\tc"],
    ["1", "x\ny"],
  ];
  const text = toClipboardText(rows);
  assert.deepEqual(parseClipboardText(text), rows);
  assert.deepEqual(parseClipboardText("one"), [["one"]]);
  assert.deepEqual(parseClipboardText("a\tb\r\n"), [["a", "b"]]);
});

test("helpers", () => {
  assert.equal(columnCount([["a"], ["a", "b", "c"], []]), 3);
  assert.ok(isNumeric("-1.5e3"));
  assert.ok(isNumeric("1,5"));
  assert.ok(!isNumeric("abc"));
  assert.ok(compareCells("2", "10") < 0);
  assert.ok(compareCells("a2", "a10") < 0);
  assert.ok(compareCells("", "a") > 0);
});

test("big file parses quickly", () => {
  const lines = ["id,name,value"];
  for (let i = 0; i < 50_000; i++) lines.push(`${i},"name ${i}",${i * 1.5}`);
  const text = lines.join("\n") + "\n";
  const t0 = performance.now();
  const doc = parseCsv(text);
  assert.equal(doc.rows.length, 50_001);
  assert.equal(serializeCsv(doc), text);
  assert.ok(performance.now() - t0 < 2000);
});
