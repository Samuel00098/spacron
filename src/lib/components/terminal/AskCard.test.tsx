// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { AskCard } from './AskCard';
import { answerDisplayLabels, answerLabels, type AskQuestion } from '$lib/services/structured-chat/ask';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async (cmd: string, args?: { name?: string }) => {
    if (cmd === 'save_pasted_image') return `C:/tmp/${args?.name ?? 'pasted.png'}`;
    return '';
  }),
  convertFileSrc: (path: string) => `asset:${path}`,
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const customQuestion: AskQuestion = {
  header: 'Design',
  text: 'Share the target layout',
  options: [{ id: 'a', label: 'Keep current', description: null }],
  multiple: false,
  allowOther: true,
};

const fixedChoiceQuestion: AskQuestion = {
  header: 'Mode',
  text: 'Pick one',
  options: [{ id: 'a', label: 'Fast', description: null }, { id: 'b', label: 'Thorough', description: null }],
  multiple: false,
  allowOther: false,
};

describe('AskCard attachments', () => {
  it('hides the attach button when allowOther is false', () => {
    render(<AskCard questions={[fixedChoiceQuestion]} onSubmit={vi.fn()} onSkip={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Attach files' })).toBeNull();
  });

  it('allows attaching files and submitting without typing text, and removes attachments cleanly', async () => {
    const onSubmit = vi.fn();
    const onPickFiles = vi.fn(async () => [
      { path: 'C:/work/mock up.png', name: 'mock up.png', preview: 'asset:C:/work/mock up.png', isImage: true },
    ]);

    render(
      <AskCard
        questions={[customQuestion]}
        onSubmit={onSubmit}
        onSkip={vi.fn()}
        onPickFiles={onPickFiles}
      />,
    );

    const continueBtn = screen.getByRole('button', { name: /Continue/ });
    expect((continueBtn as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Attach files' }));
    await waitFor(() => expect(screen.getByText('mock up.png')).toBeTruthy());
    expect((continueBtn as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(continueBtn);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    const submitted = onSubmit.mock.calls[0][0];
    expect(answerLabels(customQuestion, submitted[0])).toEqual(['Attached file: "C:/work/mock up.png"']);
    expect(answerDisplayLabels(customQuestion, submitted[0])).toEqual(['mock up.png']);

    // Removing the attachment disables submit again
    fireEvent.click(screen.getByRole('button', { name: 'Remove mock up.png' }));
    expect(screen.queryByText('mock up.png')).toBeNull();
    expect((continueBtn as HTMLButtonElement).disabled).toBe(true);
  });

  it('saves pasted images and isolates attachments per question', async () => {
    const q2: AskQuestion = { ...customQuestion, header: 'Notes', text: 'Any extra context?' };
    const onSubmit = vi.fn();

    render(<AskCard questions={[customQuestion, q2]} onSubmit={onSubmit} onSkip={vi.fn()} />);

    const input = screen.getByLabelText('Other answer');
    const file = new File([new Uint8Array([1, 2, 3])], 'clip.png', { type: 'image/png' });
    // jsdom File may lack arrayBuffer in older builds; ensure it exists
    if (!file.arrayBuffer) {
      Object.defineProperty(file, 'arrayBuffer', { value: async () => new Uint8Array([1, 2, 3]).buffer });
    }
    fireEvent.paste(input, { clipboardData: { files: [file], items: [] } });

    await waitFor(() => expect(screen.getByText('clip.png')).toBeTruthy());
    expect(invoke).toHaveBeenCalledWith('save_pasted_image', expect.objectContaining({ name: 'clip.png' }));

    // Advance to question 2 — question 1's attachment must not bleed into question 2
    fireEvent.click(screen.getByRole('button', { name: /Continue/ }));
    expect(screen.getByText('Any extra context?')).toBeTruthy();
    expect(screen.queryByText('clip.png')).toBeNull();
  });
});
