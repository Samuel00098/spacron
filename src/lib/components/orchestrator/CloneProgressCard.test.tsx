// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import { cloneJobs, type CloneJob } from '$lib/stores/cloneJobs';
import { get } from '$lib/stores/storeCompat';
import CloneProgressCard from './CloneProgressCard';

it('dismisses just the selected clone immediately while it is starting', () => {
  const job: CloneJob = { id: 'a', label: 'owner/repo', status: 'running', phase: 'Starting', percent: null, retry: () => {} };
  const other = { ...job, id: 'b' };
  cloneJobs.set([job, other]);
  const view = render(<CloneProgressCard job={job} />);
  try {
    fireEvent.click(view.getByRole('button', { name: 'Dismiss' }));
    expect(get(cloneJobs)).toEqual([other]);
  } finally {
    view.unmount();
    cloneJobs.set([]);
  }
});
