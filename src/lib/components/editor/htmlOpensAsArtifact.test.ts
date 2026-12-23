import { describe, expect, it } from 'vitest';
import { htmlOpensAsArtifact } from './EditorPanel';

describe('htmlOpensAsArtifact', () => {
  it('renders full static pages', () => {
    expect(htmlOpensAsArtifact('<!DOCTYPE html><html><body>hi</body></html>')).toBe(true);
  });
  it('shows fragments and scripted pages as source', () => {
    expect(htmlOpensAsArtifact('<div>snippet</div>')).toBe(false);
    expect(htmlOpensAsArtifact('<html><body><script>run()</script></body></html>')).toBe(false);
  });
});
