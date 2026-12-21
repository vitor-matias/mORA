import { describe, expect, it } from 'vitest';
import { visibleFeed } from './podcastFeed';

const item = (hour: string, date: string) =>
    `    <item>\n      <title>${hour}</title>\n      <pubDate>${date}</pubDate>\n    </item>\n`;
const FEED = '<rss><channel>\n    <title>Oremus</title>\n    <lastBuildDate>Mon, 21 Dec 2026 21:30:00 +0000</lastBuildDate>\n'
    + item('Completas', 'Mon, 21 Dec 2026 21:30:00 +0000') + item('Laudes', 'Mon, 21 Dec 2026 07:00:00 +0000')
    + item('Velha', 'Sun, 20 Dec 2026 21:30:00 +0000') + item('Sem data', 'amanhã') + '  </channel>\n</rss>\n';

describe('visibleFeed', () => {
    it('leaves out episodes whose time has not come', () => {
        const shown = visibleFeed(FEED, new Date('2026-12-21T08:00:00Z'));
        expect(shown).toContain('<title>Laudes</title>');
        expect(shown).toContain('<title>Velha</title>');
        expect(shown).not.toContain('Completas');
        expect(shown).not.toContain('Sem data');
        expect(shown).toContain('<lastBuildDate>Mon, 21 Dec 2026 07:00:00 +0000</lastBuildDate>');
        expect(shown).toMatch(/<title>Oremus<\/title>[\s\S]*<\/channel>\n<\/rss>\n$/);
    });

    it('shows an episode from its very time', () => {
        expect(visibleFeed(FEED, new Date('2026-12-21T21:30:00Z'))).toContain('<title>Completas</title>');
    });
});
