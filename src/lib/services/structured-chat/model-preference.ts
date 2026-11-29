const key = (agent: string) => `spacron_structured_default_model:${agent}`;

export function preferredStructuredModel(agent: string): string | null {
  try {
    return localStorage.getItem(key(agent)) || null;
  } catch {
    return null;
  }
}

export function rememberStructuredModel(agent: string, model: string): void {
  try {
    localStorage.setItem(key(agent), model);
  } catch {
    // Model selection still works when browser storage is unavailable.
  }
}
