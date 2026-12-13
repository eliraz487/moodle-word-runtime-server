export type MoodleSectionOrderItem = {
  cmid: string;
  kind: string;
  name?: string;
};

const QUESTION_ACTIVITIES = new Set(["choice", "forum", "stickynotes", "wordcloud"]);

export function planLessonFirstSectionOrder(items: MoodleSectionOrderItem[]): {
  orderedIds: string[];
  moves: Array<{ cmid: string; beforeCmid: string }>;
} {
  const ids = items.map((item) => item.cmid);
  if (new Set(ids).size !== ids.length) {
    throw new Error("Course section contains duplicate module IDs.");
  }
  const lessons = items.filter((item) => !QUESTION_ACTIVITIES.has(item.kind));
  const activities = items.filter((item) => QUESTION_ACTIVITIES.has(item.kind));
  const lessonNumber = (item: MoodleSectionOrderItem) => item.kind === "moeworksheets"
    ? item.name?.match(/^\s*(\d+)\s*[.)]/u)?.[1]
    : undefined;
  const numberedLessons = lessons.filter((item) => lessonNumber(item) !== undefined)
    .sort((left, right) => Number(lessonNumber(left)) - Number(lessonNumber(right)));
  let numberedIndex = 0;
  const orderedLessons = lessons.map((item) => lessonNumber(item) === undefined
    ? item
    : numberedLessons[numberedIndex++]);
  const orderedIds = [...orderedLessons, ...activities].map((item) => item.cmid);
  const working = [...ids];
  const moves: Array<{ cmid: string; beforeCmid: string }> = [];
  for (const [index, cmid] of orderedIds.entries()) {
    if (working[index] === cmid) continue;
    moves.push({ cmid, beforeCmid: working[index] });
    working.splice(working.indexOf(cmid), 1);
    working.splice(index, 0, cmid);
  }
  return { orderedIds, moves };
}
