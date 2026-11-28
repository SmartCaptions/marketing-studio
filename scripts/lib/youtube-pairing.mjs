/**
 * Pair published Shorts with the channel's uploads by title. A title shared by two Shorts or two
 * uploads cannot say which video is which, so neither side of it is paired.
 *
 * @param {Array<{postId: string, title: string}>} shorts
 * @param {Array<{videoId: string, title: string}>} uploads
 * @returns {{paired: Array<{postId: string, videoId: string}>, ambiguous: string[], unmatched: string[]}}
 *   ambiguous and unmatched hold post ids
 */
export function pairShorts(shorts, uploads) {
  const count = (list) => list.reduce((map, {title}) => map.set(title, (map.get(title) ?? 0) + 1), new Map());
  const shortTitles = count(shorts);
  const uploadTitles = count(uploads);
  const videoFor = new Map(uploads.map(({videoId, title}) => [title, videoId]));
  const result = {paired: [], ambiguous: [], unmatched: []};
  for (const {postId, title} of shorts) {
    if (!uploadTitles.has(title)) result.unmatched.push(postId);
    else if (shortTitles.get(title) > 1 || uploadTitles.get(title) > 1) result.ambiguous.push(postId);
    else result.paired.push({postId, videoId: videoFor.get(title)});
  }
  return result;
}
