import { describe, expect, it } from "vitest";
import { mergeCommentSnapshots } from "../src/threads";

describe("comments: объединение снимков одной страницы", () => {
  const a = {author:"@a",text:"first"};
  const b = {author:"@b",text:"second"};
  const c = {author:"@c",text:"third"};
  it("сохраняет исчезнувший при прокрутке ответ и добавляет новый", () => {
    expect(mergeCommentSnapshots([a,b], [b,c], 30)).toEqual([a,b,c]);
  });
  it("сохраняет порядок, ограничивает число ответов и не объединяет ответы разных авторов", () => {
    const other = {author:"@other",text:"first"};
    expect(mergeCommentSnapshots([a], [other,c], 2)).toEqual([a,other]);
    expect(mergeCommentSnapshots([a], [c], 0)).toEqual([]);
  });
  it("не придумывает комментарии при пустых снимках", () => {
    expect(mergeCommentSnapshots([], [], 30)).toEqual([]);
  });
});
