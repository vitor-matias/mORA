/**
 * The podcast feed as it may be shown at `now`: scripts/audio/publish.py lists each Hour at the time it is
 * prayed, and an episode stays out of the feed until then. Many podcast apps show whatever a feed lists,
 * whatever its date, so this is the only way to have them appear at their Hour.
 */
export function visibleFeed(xml: string, now: Date): string {
    let newest = '';
    const feed = xml.replace(/[ \t]*<item>[\s\S]*?<\/item>\s*/g, (item) => {
        const published = item.match(/<pubDate>([^<]+)<\/pubDate>/)?.[1] ?? '';
        const time = Date.parse(published);
        // An item without a readable date is never shown: it may be one not meant for now.
        if (!(time <= now.getTime())) return '';
        if (!newest || time > Date.parse(newest)) newest = published;
        return item;
    });
    return newest ? feed.replace(/<lastBuildDate>[^<]*<\/lastBuildDate>/, `<lastBuildDate>${newest}</lastBuildDate>`) : feed;
}
