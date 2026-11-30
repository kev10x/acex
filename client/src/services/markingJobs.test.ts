import { vi } from 'vitest';
import api, { runMarkingJob } from './api';

const reply = (data: unknown) => Promise.resolve({ data } as any);

describe('runMarkingJob', () => {
  afterEach(() => vi.restoreAllMocks());

  it('starts a job, polls until it finishes, and resolves like a direct request', async () => {
    const post = vi.spyOn(api, 'post').mockImplementation(() => reply({ job_id: 'j1' }));
    const statuses = [
      { status: 'processing' },
      { status: 'completed', http_status: 200, response: { success: true, result: { id: 9 } } }
    ];
    const get = vi.spyOn(api, 'get').mockImplementation(() => reply(statuses.shift()));
    const res = await runMarkingJob('single', { assignment_id: 3 }, undefined, 1);
    expect(post).toHaveBeenCalledWith('/mark/jobs', { kind: 'single', assignment_id: 3 }, { signal: undefined });
    expect(get).toHaveBeenCalledTimes(2);
    expect(res).toEqual({ data: { success: true, result: { id: 9 } }, status: 200 });
  });

  it('rejects like axios when the marking failed', async () => {
    vi.spyOn(api, 'post').mockImplementation(() => reply({ job_id: 'j2' }));
    vi.spyOn(api, 'get').mockImplementation(() => reply({ status: 'failed', http_status: 404, response: { error: 'Rubric not found' }, error_message: 'Rubric not found' }));
    await expect(runMarkingJob('multiple', {}, undefined, 1)).rejects.toMatchObject({ response: { status: 404, data: { error: 'Rubric not found' } } });
  });

  it('keeps polling through brief network errors', async () => {
    vi.spyOn(api, 'post').mockImplementation(() => reply({ job_id: 'j3' }));
    let calls = 0;
    vi.spyOn(api, 'get').mockImplementation(() => {
      calls += 1;
      if (calls < 3) return Promise.reject(Object.assign(new Error('502'), { response: { status: 502 } }));
      return reply({ status: 'completed', http_status: 200, response: { ok: true } });
    });
    await expect(runMarkingJob('single', {}, undefined, 1)).resolves.toEqual({ data: { ok: true }, status: 200 });
  });

  it('tells the server to stop and rejects as cancelled when aborted', async () => {
    const post = vi.spyOn(api, 'post').mockImplementation((url: string) => reply(url === '/mark/jobs' ? { job_id: 'j4' } : { success: true }));
    vi.spyOn(api, 'get').mockImplementation(() => reply({ status: 'processing' }));
    const controller = new AbortController();
    const running = runMarkingJob('multiple', {}, controller.signal, 5);
    setTimeout(() => controller.abort(), 20);
    await expect(running).rejects.toMatchObject({ code: 'ERR_CANCELED' });
    expect(post).toHaveBeenCalledWith('/mark/jobs/j4/cancel');
  });
});
