// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';

vi.mock('@/lib/agendaNostr', () => ({ fetchVaticanTheme: async () => null }));
const { fetchMonthlyIntention } = await import('./intentions');

it('reads the intention without giving its HTML to the live page', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify([{
        slug: 'setembro-2026-intencao-do-papa', date: '2026-08-30T10:00:00', link: 'https://x.test/',
        title: { rendered: 'Setembro' },
        content: { rendered: '<p>Rezemos pela &aacute;gua<img src=x onerror="alert(1)"></p><p>Amen.</p>' },
    }])));
    // Assigning innerHTML runs `onerror` even on an element never attached.
    const innerHTML = vi.spyOn(Element.prototype, 'innerHTML', 'set');

    expect((await fetchMonthlyIntention(new Date(2026, 8, 10)))?.title).toBe('Rezemos pela água\nAmen.');
    expect(innerHTML).not.toHaveBeenCalled();
});
