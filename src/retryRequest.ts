export function retryRequest<T>(
  request: () => Promise<T>,
  onSuccess: (value: T) => void,
  refreshInterval?: number,
) {
  let stopped = false;
  let timer: number | undefined;
  let retryDelay = 2_000;

  async function run() {
    let value: T;
    try {
      value = await request();
    } catch {
      if (stopped) return;
      timer = window.setTimeout(run, retryDelay);
      retryDelay = Math.min(retryDelay * 2, 30_000);
      return;
    }

    if (stopped) return;
    retryDelay = 2_000;
    onSuccess(value);
    if (refreshInterval !== undefined) timer = window.setTimeout(run, refreshInterval);
  }

  void run();
  return () => {
    stopped = true;
    window.clearTimeout(timer);
  };
}
