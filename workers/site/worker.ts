import { visibleFeed } from '../../src/lib/podcastFeed';

/**
 * The site is the built app (dist/), served as static assets. Only /feed.xml comes here first
 * (wrangler.jsonc, run_worker_first): the podcast feed, without the episodes whose Hour has not come.
 */
interface Env {
    ASSETS: { fetch(request: Request): Promise<Response> };
    AUDIO: { get(key: string): Promise<{ text(): Promise<string> } | null> };
}

export default {
    async fetch(request: Request, env: Env): Promise<Response> {
        if (new URL(request.url).pathname !== '/feed.xml') return env.ASSETS.fetch(request);
        const feed = await env.AUDIO.get('audio/podcast/feed.xml');
        if (!feed) return new Response('No podcast yet.', { status: 404 });
        return new Response(visibleFeed(await feed.text(), new Date()), {
            // Short, so that an Hour appears within minutes of its time.
            headers: { 'content-type': 'application/rss+xml; charset=utf-8', 'cache-control': 'public, max-age=300' },
        });
    },
};
