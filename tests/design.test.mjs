import assert from "node:assert/strict";
import test from "node:test";
import { TYPE, bubbleStep, contrastRatio, even, isDarkColor, mix, proseScale, readableOn, withAlpha } from "../shared/design.ts";
import * as labels from "../shared/labels.ts";
import { translator } from "../shared/i18n.ts";

// 既有断言按简体中文书写;英文见 i18n.test.mjs。
const zh = translator("zh-CN");
const { fullStamp } = labels;
const stampTime = (iso, now) => labels.stampTime(iso, zh, now);

test("reading text follows the host content size on better-paseo's 1.5 grid", () => {
  assert.equal(even(22.5), 22);
  assert.equal(even(23), 24);
  assert.deepEqual(proseScale(15), {
    body: { size: 15, lineHeight: 22 },
    secondary: { size: 14, lineHeight: 20 },
    small: { size: 13, lineHeight: 18 },
  });
  assert.deepEqual(proseScale(16).body, { size: 16, lineHeight: 24 });
  // 气泡与输入框和宿主自己的气泡一致:正文 × 1.4。
  assert.deepEqual(bubbleStep(15), { size: 15, lineHeight: 21 });
  assert.deepEqual(bubbleStep(18), { size: 18, lineHeight: 25 });
});

test("interface text never drops below 12 and always pairs a size with a line height", () => {
  for (const [name, step] of Object.entries(TYPE)) {
    assert.ok(step.size >= 12, `${name} is at least 12`);
    assert.ok(step.lineHeight > step.size, `${name} has leading`);
  }
  // 会换行的说明比同字号的单行标签多给行距。
  assert.ok(TYPE.labelRead.lineHeight > TYPE.label.lineHeight);
  assert.ok(TYPE.captionRead.lineHeight > TYPE.caption.lineHeight);
});

test("colours are mixed from the theme, never invented", () => {
  assert.equal(mix("#000000", "#ffffff", 0), "#000000");
  assert.equal(mix("#000000", "#ffffff", 0.5), "#808080");
  assert.equal(mix("#fff", "#000", 0.1), "#e6e6e6");
  assert.equal(mix("not-a-colour", "#000000", 0.5), "not-a-colour");
  assert.equal(mix("rgb(255, 0, 0)", "#0000ff", 1), "#0000ff");
  assert.equal(withAlpha("#ff0000", 0.5), "rgba(255, 0, 0, 0.5)");
  assert.equal(withAlpha("#ff000080", 0.5), "rgba(255, 0, 0, 0.251)");
  assert.equal(withAlpha("var(--x)", 0.5), "var(--x)");
  assert.equal(isDarkColor("#18181b"), true);
  assert.equal(isDarkColor("#ffffff"), false);
});

test("hue text is pulled toward the foreground until it reads at 4.5:1", () => {
  const ground = "#ffffff";
  const amber = "#eab308";
  assert.ok(contrastRatio(amber, ground) < 4.5);
  const text = readableOn(amber, [ground], "#111111");
  assert.ok(contrastRatio(text, ground) >= 4.5);
  assert.notEqual(text, "#111111", "stops as soon as it reads, keeping the hue");
  assert.equal(readableOn("#111111", [ground], "#000000"), "#111111");
});

test("timeline stamps drop today's date and the current year", () => {
  const now = new Date(2026, 10, 6, 18, 30).getTime();
  assert.equal(stampTime(new Date(2026, 10, 6, 9, 5).toISOString(), now), "09:05");
  assert.equal(stampTime(new Date(2026, 9, 31, 23, 59).toISOString(), now), "10月31日 23:59");
  assert.equal(stampTime(new Date(2025, 0, 2, 7, 0).toISOString(), now), "2025年1月2日 07:00");
  assert.equal(stampTime("", now), "");
  assert.equal(stampTime("garbage", now), "");
  assert.equal(fullStamp(new Date(2026, 10, 6, 9, 5, 7).toISOString()), "2026-11-06 09:05:07");
});
