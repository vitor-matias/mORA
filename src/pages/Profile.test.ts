// @vitest-environment jsdom
// The profile form: what "Guardar" is allowed to publish, and for whom.

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const { profiles, publish } = vi.hoisted(() => ({ profiles: {} as Record<string, object>, publish: vi.fn() }));
vi.mock('@/lib/nostr', () => ({
    fetchNostrProfile: async (pubkey: string) => profiles[pubkey] ?? null,
    publishNostrProfile: publish,
}));
vi.mock('@/components/palavra/MyBadges', () => ({ MyBadges: () => null }));
vi.mock('@/components/RelayStatus', () => ({ RelayStatus: () => null }));
vi.mock('@/components/layout/PageHeader', () => ({ PageHeader: () => null }));

window.matchMedia ??= (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { default: Profile } = await import('./Profile');
const { useAuthStore } = await import('@/store/auth');

let root: Root;
const signIn = () => act(async () => useAuthStore.getState().generateLocalKey());
const press = (label: string) => act(async () => {
    [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)!.click();
});
const nameBox = () => document.querySelector<HTMLInputElement>('input[placeholder="O teu nome..."]')!;
const type = (value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(nameBox(), value);
    nameBox().dispatchEvent(new Event('input', { bubbles: true }));
});
async function open() {
    root = createRoot(document.body.appendChild(document.createElement('div')));
    await act(async () => root.render(createElement(MemoryRouter, null, createElement(Profile))));
}

beforeEach(() => {
    publish.mockReset().mockImplementation(async (changes: object) => changes);
    vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(async () => {
    await act(async () => root.unmount());
    document.body.innerHTML = '';
    vi.restoreAllMocks();
});

it('publishes only the field that was changed', async () => {
    await signIn(); // Its profile cannot be read, so the picture is unknown.
    await open();
    await press('Editar Perfil');
    await type('Maria');
    await press('Guardar');
    expect(publish).toHaveBeenCalledExactlyOnceWith({ name: 'Maria', display_name: 'Maria', picture: undefined });
});

it('publishes nothing when nothing was changed', async () => {
    await signIn();
    await open();
    await press('Editar Perfil');
    await press('Guardar');
    expect(publish).not.toHaveBeenCalled();
});

it('never carries one account\'s name into the next', async () => {
    await signIn();
    profiles[useAuthStore.getState().login!.pubkey] = { name: 'Alice', picture: 'https://x.test/a.png' };
    await open();
    await press('Editar Perfil');
    expect(nameBox().value).toBe('Alice');
    await type('Alice B.');

    await act(async () => useAuthStore.getState().logout());
    await signIn();

    expect(nameBox().value).toBe('');
    await press('Guardar');
    expect(publish).not.toHaveBeenCalled();
});

it('says so when the save fails, and keeps what was typed', async () => {
    publish.mockRejectedValue(new Error('no relay'));
    await signIn();
    await open();
    await press('Editar Perfil');
    await type('Maria');
    await press('Guardar');
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('Não foi possível guardar');
    expect(nameBox().value).toBe('Maria');
});
