export const FOLLOW_UP_INSTRUCTION = '\n\n<spacron-follow-up-instruction>After your final response, optionally suggest one short, useful next message the user could send, in the user voice. Put it on one line inside <spacron-follow-up>...</spacron-follow-up>. Omit it if no useful follow-up exists. Never perform the suggested action automatically.</spacron-follow-up-instruction>';

export function followUpSuggestion(text: string): string {
  const match = /<spacron-follow-up>([^]*?)<\/spacron-follow-up>/.exec(text);
  const suggestion = match?.[1].trim() ?? '';
  return suggestion && suggestion.length <= 240 && !suggestion.includes('\n') ? suggestion : '';
}

export function stripFollowUp(text: string): string {
  return text.replace(/<spacron-follow-up-instruction>[^]*?(?:<\/spacron-follow-up-instruction>|$)/g, '')
    .replace(/<spacron-follow-up>[^]*?(?:<\/spacron-follow-up>|$)/g, '').trimEnd();
}
