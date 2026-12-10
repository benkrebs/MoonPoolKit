import assert from "node:assert/strict";
import { test } from "node:test";
import { cellBreaksFromHtml, cellListPrefix, cellMenuItems, cellSlashFilter, continueCellLine, filterCellMenu, itemPrefix, toggledTask } from "./markdown-cells.ts";

test("cellListPrefix recognises bullet, ordered and task lines", () => {
  assert.deepEqual(cellListPrefix("• Milch"), { kind: "bullet", text: "• " });
  assert.deepEqual(cellListPrefix("12. Schritt"), { kind: "ordered", text: "12. ", number: 12 });
  assert.deepEqual(cellListPrefix("☑ erledigt"), { kind: "task", text: "☑ " });
  assert.equal(cellListPrefix("Text"), null);
  assert.equal(cellListPrefix("1.5 Liter"), null);
});

test("continueCellLine continues, ends or breaks", () => {
  assert.deepEqual(continueCellLine("• Milch"), { action: "continue", prefix: "• " });
  assert.deepEqual(continueCellLine("3. drei"), { action: "continue", prefix: "4. " });
  assert.deepEqual(continueCellLine("☑ fertig"), { action: "continue", prefix: "☐ " }, "new tasks start open");
  assert.deepEqual(continueCellLine("• "), { action: "end", remove: 2 });
  assert.deepEqual(continueCellLine("4. "), { action: "end", remove: 3 });
  assert.deepEqual(continueCellLine("Hallo"), { action: "break" });
  assert.deepEqual(continueCellLine(""), { action: "break" });
});

test("itemPrefix and toggledTask", () => {
  assert.equal(itemPrefix("ordered"), "1. ");
  assert.equal(itemPrefix("task"), "☐ ");
  assert.equal(toggledTask("☐"), "☑");
  assert.equal(toggledTask("☑"), "☐");
  assert.equal(toggledTask("x"), null);
});

test("slash filter at the start of a cell line", () => {
  assert.equal(cellSlashFilter("/"), "");
  assert.equal(cellSlashFilter("/auf"), "auf");
  assert.equal(cellSlashFilter("text /auf"), null);
  assert.equal(cellSlashFilter("/a/b"), null);
  const items = cellMenuItems((de) => de);
  assert.deepEqual(filterCellMenu(items, "todo").map((i) => i.id), ["task"]);
  assert.deepEqual(filterCellMenu(items, "Liste").map((i) => i.id), ["bullet", "ordered", "task"]);
  assert.equal(filterCellMenu(items, "").length, 4);
});

interface N {
  type: string;
  value?: string;
  children?: N[];
}

test("cellBreaksFromHtml turns <br> in cells into breaks only", () => {
  const tree: N = {
    type: "root",
    children: [
      { type: "paragraph", children: [{ type: "html", value: "<br>" }] },
      {
        type: "table",
        children: [
          {
            type: "tableRow",
            children: [{ type: "tableCell", children: [{ type: "text", value: "a" }, { type: "html", value: "<br/>" }, { type: "text", value: "b" }, { type: "html", value: "<span>" }] }],
          },
        ],
      },
    ],
  };
  cellBreaksFromHtml(tree);
  assert.equal(tree.children?.[0]?.children?.[0]?.type, "html", "outside tables untouched");
  const cell = tree.children?.[1]?.children?.[0]?.children?.[0];
  assert.deepEqual(cell?.children?.map((c) => c.type), ["text", "break", "text", "html"]);
});
