/* guide.js
 * Plain-English help for Chaos Lab: what each setting means, how to read each chart,
 * a guided tour, what to expect from each scenario, a glossary, and diagnose(), which turns
 * the live numbers into a one-paragraph explanation. No DOM access.
 */
(function (root) {
  'use strict';

  const ms = (v) => (v >= 1000 ? (v / 1000).toFixed(1) + ' s' : v >= 100 ? Math.round(v) + ' ms' : v >= 10 ? v.toFixed(0) + ' ms' : v.toFixed(1) + ' ms');
  const pc = (v) => (v >= 10 ? Math.round(v) : v.toFixed(1)) + '%';

  // ---------- what each setting means ----------
  const KNOBS = {
    rate: {
      what: 'How many requests arrive each second. The worker handles them one at a time.',
      effect: 'Each request needs a few milliseconds of work, so a healthy worker copes with far more than 60 a second. Faults make each request slower, and then the same rate is too much and a queue forms.',
      try: 'Set it to 40 together with a CPU speed of 20% and watch requests start to wait.',
    },
    hitPct: {
      what: 'The share of requests answered from a cache. The rest have to ask the database.',
      effect: 'The database read is the slow step and the one the I/O faults hit. A high hit rate shields most requests from a slow database, and 0% exposes all of them.',
      try: 'Turn on stalls, then compare 100% (almost no effect) with 0% (every request is slow).',
    },
    particles: {
      what: 'How many dots the physics step moves in every frame.',
      effect: 'More dots means more work per frame. A frame has 16.7 ms at 60 frames a second, and once the work no longer fits, frames are late.',
      try: 'Raise it until the late-frame count starts to climb, then lower the CPU speed to see the same effect.',
    },
    memMB: {
      what: 'The most memory the workload may use. This is a real WebAssembly memory limit, not a pretend number.',
      effect: 'When the workload asks for more than the limit, the request fails with an out-of-memory event. Changing it restarts the workload.',
      try: 'Set it to 2 MB with "Kept per request" at 48 KB and watch memory climb to the dashed line.',
    },
    leakKB: {
      what: 'How much memory each request keeps after it finishes, like a cache that never removes anything.',
      effect: '0 means nothing is kept. Above 0, memory grows with every request until it reaches the limit. Then requests fail, and after three failures in a row the workload resets itself and starts again.',
      try: 'Raise it slowly. A bigger leak reaches the limit sooner and the sawtooth gets narrower.',
    },
    allocKB: {
      what: 'A temporary buffer each request needs while it runs.',
      effect: 'It is released when the request ends (apart from the part that leaks). A big buffer needs more room at once, so a small memory limit fails sooner.',
      try: 'Set the limit to 1 MB and raise this to 256 KB to see how much headroom a request needs.',
    },
    stallPct: {
      what: 'The share of database reads that are slowed down.',
      effect: 'Stalled reads take longer by the "Stall length". Only requests that miss the cache read the database, so the effect is smaller than the percentage suggests.',
      try: 'Set it to 35% and watch the red p95 line leave the green median line while most requests stay fast.',
    },
    stallMs: {
      what: 'How much longer a stalled read takes.',
      effect: 'If the stalled read still finishes before the timeout, the request is only slower. If it would take longer than the timeout, the service gives up and the request fails.',
      try: 'Compare 100 ms with 400 ms, with the timeout at 250 ms.',
    },
    ioErrPct: {
      what: 'The share of database reads that fail straight away, like a refused connection.',
      effect: 'A failed read is fast, so it costs little time. With retries it is tried again, and without them the request fails.',
      try: 'Set it to 20% with retries at 0, then at 3. Retries hide the errors but take more time.',
    },
    timeoutMs: {
      what: 'How long the service waits for a database read before giving up.',
      effect: 'A short timeout fails fast and frees the worker, but loses requests. A long timeout holds the worker while it waits, which delays everything behind it.',
      try: 'With stalls of 180 ms, move the timeout from 400 ms down to 100 ms and watch slowness turn into failures.',
    },
    retries: {
      what: 'How many more times a failed read is attempted.',
      effect: 'Retries can rescue a request when the problem is brief. When the database is slow for everyone, each retry keeps the worker busy longer and other requests queue up. That is a retry storm.',
      try: 'Set stalls to 60% and 400 ms, the timeout to 250 ms, then compare retries at 0 and at 3.',
    },
    cpuPct: {
      what: 'The share of the time the workload is allowed to run. 100% is full speed.',
      effect: 'At 25% the computing steps (parse and render, or the physics step) take about four times longer. This is cooperative: the workload pauses itself, because a browser cannot slow a thread down from outside.',
      try: 'Drop it in steps of 5 and find the point where requests start to queue, or frames start to drop.',
    },
    jankPct: {
      what: 'The share of frames that get a random pause.',
      effect: 'It imitates a long task or garbage collection that blocks the frame loop. The average frame rate barely moves, but the picture stutters.',
      try: 'Set it to 15% with a 40 ms pause and watch the frame time chart.',
    },
    jankMs: {
      what: 'How long each pause lasts.',
      effect: 'A frame that takes more than 16.7 ms misses a screen refresh. A 40 ms pause skips about two refreshes.',
      try: 'Compare 20 ms (one skipped refresh) with 100 ms (a visible freeze).',
    },
  };

  // ---------- how to read each chart ----------
  const CHARTS = {
    api: {
      lat: { what: 'For each second, how long requests took from arriving to being answered, including any time spent waiting in the queue. The vertical axis is time. The green line is the median: half of requests were faster. The red line is the p95: 1 request in 20 was slower.',
        healthy: 'Both lines low, flat and close together.',
        watch: ['Red rising while green stays low: a slow tail. Some requests suffer while most are fine.', 'Both lines rising together: everything is slow, or a queue is forming.', 'A dashed marker is a setting you changed. Look at what the lines do right after it.'] },
      out: { what: 'How many requests finished in each second. Blue were answered successfully, red failed.',
        healthy: 'All blue, with a height close to the request rate you set.',
        watch: ['Red bars: failures. The status line above says why.', 'Bars getting shorter while the request rate stays the same: the service is falling behind.', 'A gap with no bars: the worker was blocked for that whole second.'] },
      res: { what: 'The memory the workload has grown to, with its limit as the dashed red line. WebAssembly memory only grows. It never shrinks, even when the workload resets itself.',
        healthy: 'Flat and well below the limit.',
        watch: ['A steady climb towards the limit: a memory leak.', 'Touching the limit while failed requests appear: out of memory.', 'A flat line at the limit after a reset is normal, because the workload reuses memory it already has.'] },
    },
    frames: {
      lat: { what: 'How long each frame took, per second. The green line is the median frame and the red line is the 95th percentile. The yellow dashed line is the 16.7 ms available at 60 frames a second.',
        healthy: 'Both lines well under the yellow line.',
        watch: ['Red above the yellow line while green is below it: stutter. Most frames are fine and a few are late.', 'Both lines above the yellow line: every frame is too slow, and the frame rate falls.'] },
      out: { what: 'How many frames were produced each second. Blue made their screen refresh and red were late, meaning they missed at least one refresh.',
        healthy: 'About 60 blue bars and almost no red.',
        watch: ['Red bars: late frames, seen as stutter.', 'A total well below 60: frames are taking more than one refresh each. On a real screen the rate settles on 30, 20 or 15.'] },
      res: { what: 'The particles the workload moved. The worker drew this picture itself, from numbers the WebAssembly code produced.',
        healthy: 'Dots moving smoothly.',
        watch: ['When frames are late, the picture updates less often. The motion is the same, but it looks choppy.'] },
    },
    waterfall: { what: 'One request, or one frame, laid out in time from left to right. Each row is a step. Steps indented under another are part of it. The top bar is the whole request.',
      healthy: 'Short bars, no gray bar.',
      watch: ['A gray "queue.wait" bar: the request waited for the worker before any work began.', 'A red bar: that step failed.', 'White diamonds are events inside a step, such as a retry, a cache miss or an out-of-memory failure.', 'Hover a bar for exact times and details. Use this view for the question "where did this one request spend its time?"'] },
    flame: { what: 'The same steps added up across every request in the last 10 seconds. The top bar is the whole request. The bars beneath it are its parts, and the width of each is its share of all the time.',
      healthy: 'Spread over the steps you expect (parse and render for a request, physics for a frame).',
      watch: ['A wide bar that does not belong: the main cost. Anything wide under the root is where to look first.', 'The list under the graph names the steps where the most time is spent inside the step itself.', 'Use this view for the question "where does the time go overall?"'] },
    kpis: {
      api: [
        ['Replies per second', 'How many requests were answered in the last 5 seconds, per second. It should match the request rate you set. If it is lower, the service is falling behind.'],
        ['Latency, median', 'The time a typical request took, from arriving to being answered. Half were faster than this.'],
        ['Latency, p95', 'The time that 19 in 20 requests beat. It shows how bad the slow ones are. Averages hide this, which is why it is shown.'],
        ['Failed', 'The share of requests that returned an error, such as a database timeout or running out of memory.'],
        ['Wasm memory', 'The memory the workload has grown to, and the limit it may not exceed.'],
        ['Queue wait, average', 'How long requests waited for the worker before any work started. Near zero is healthy. Large means the worker is the bottleneck.'],
      ],
      frames: [
        ['Frames per second', 'How many frames were produced. 60 is a smooth display.'],
        ['Frame time, median', 'How long a typical frame took. It must stay under 16.7 ms to hold 60 frames a second.'],
        ['Frame time, p95', 'How long the slower frames took. This is where stutter shows.'],
        ['Late frames', 'The share of frames that took longer than 16.7 ms and so missed a screen refresh.'],
        ['Missed refreshes per second', 'How many screen refreshes were skipped in total. A 40 ms frame skips about two.'],
        ['Particles', 'How many dots the physics step moves in every frame.'],
      ],
    },
  };

  // ---------- terms ----------
  const GLOSSARY = [
    ['Request', 'One call to the service. Here, a small simulated web request that is parsed, answered from a cache or the database, and rendered.'],
    ['Latency', 'The time from a request arriving until it is answered. It includes time spent waiting in the queue.'],
    ['Median (p50)', 'The middle value. Half of requests were faster and half were slower.'],
    ['p95', 'The value 95% of requests beat. It is the 1-in-20 slow request. p99 is the 1-in-100.'],
    ['Queue and queue wait', 'The worker handles one request at a time. A request that arrives while it is busy waits in line, and that wait is the queue wait.'],
    ['Timeout', 'How long the service waits for something before giving up and failing the request.'],
    ['Retry', 'Trying a failed step again. It helps when the problem is brief and hurts when the dependency is slow for everyone.'],
    ['Retry storm', 'Retries add work to an already slow system, which makes it slower, which causes more failures and more retries.'],
    ['Stall', 'A call that takes much longer than normal. Here, a database read that is slowed down on purpose.'],
    ['Out of memory (OOM)', 'The workload asked for more memory than its limit allows, so the request failed.'],
    ['Memory leak', 'Memory that is kept after it is no longer needed, so usage only goes up.'],
    ['Throttle', 'Limiting how much of the time something may run.'],
    ['Frame, frame budget and vsync', 'A screen shows a new picture 60 times a second, so each frame has 16.7 ms. A frame that takes longer misses the refresh and is shown late. The refresh moment is the vsync.'],
    ['Jank', 'Stutter caused by frames that arrive late.'],
    ['Trace', 'The full record of one request (or one frame), made of steps.'],
    ['Span', 'One step inside a trace, such as "parse" or "db.query", with a start, an end and details.'],
    ['Event', 'A moment inside a span, such as a retry or an out-of-memory failure. It is drawn as a white diamond.'],
    ['Flamegraph', 'Many traces added together, showing how much of all the time each step takes.'],
    ['WebAssembly', 'A compact program format that browsers run at near-native speed in a sandbox. The service here is WebAssembly code.'],
    ['OpenTelemetry (OTLP)', 'A standard format for traces. The download button saves the traces in that format so other tools can open them.'],
  ];

  // ---------- what to expect from each scenario ----------
  const EXPECT = {
    base: ['Median latency of about 10 ms and p95 under about 20 ms.', 'Failed 0%, queue wait close to 0.', 'Memory flat at about 0.25 MB.'],
    slowdb: ['Median still about 10 ms, but the p95 climbs to roughly 190 ms.', 'Failed stays at 0%, because the stalls finish before the 400 ms timeout.', 'The slowest traces have an io.read bar of about 180 ms.'],
    storm: ['Latency starts normal, then climbs from milliseconds to seconds within about 20 seconds.', 'Queue wait grows to hundreds of milliseconds or more, and the status line says requests are queuing.', 'A slow trace shows a long gray queue.wait bar and several io.read bars for the same request.'],
    leak: ['Memory climbs to the dashed line, then drops back, repeating every few seconds.', 'Failed rises to roughly 10% to 15%, only while memory is at the limit.', 'A failed trace has an out-of-memory event on alloc.buffer.'],
    cpu: ['Parse and render take about eight times longer than in the baseline.', 'Latency keeps climbing and queue wait reaches seconds.', 'In the flamegraph, queue.wait is the widest bar.'],
    frames: ['About 60 frames per second, all on time.', 'Frame time around 2 to 6 ms, a fraction of the 16.7 ms budget.', 'Late frames about 0%.'],
    jank: ['The frame rate drops to roughly 40 to 50 frames per second.', 'About 15% to 20% of frames are late. Median frame time stays low, and the p95 jumps to about 40 ms.', 'A jank.injected bar fills most of each late frame.'],
    fcpu: ['Frames per second falls to about 30 or 20 and settles there.', 'Every frame is late: median frame time is above 16.7 ms.', 'The physics bar is about three times longer than at full speed.'],
  };

  // ---------- the guided tour ----------
  // fresh: start a new run. Otherwise the settings are applied to the run in progress.
  const TOUR = [
    { title: 'The healthy baseline', fresh: true, cfg: {},
      do: 'This starts a request handler at 10 requests a second with nothing wrong. Give it about 10 seconds.',
      look: ['The status line says the service is healthy.', 'Latency chart: two low, flat lines, around 10 ms for the median.', 'Failed is 0% and queue wait is about 0.', 'In section 4, open a trace. You will see parse, a cache lookup, and either a database read or a buffer and render.'],
      means: 'This is what normal looks like. Remember these numbers, because every later step is compared with them.' },
    { title: 'Make the database slow', cfg: { stallPct: 35, stallMs: 180, timeoutMs: 400 },
      do: 'A third of database reads now take 180 ms longer. They still finish before the 400 ms timeout.',
      look: ['The red p95 line leaves the green median line, which stays low.', 'Failed stays at 0%.', 'Section 4: sort by slowest and open the top trace. One io.read bar is long.'],
      means: 'Most users notice nothing, but a few wait much longer. This is a slow tail. An average would hide it, which is why percentiles matter.' },
    { title: 'Add a short timeout', cfg: { stallPct: 35, stallMs: 180, timeoutMs: 100 },
      do: 'The timeout drops from 400 ms to 100 ms, which is shorter than the 180 ms stall.',
      look: ['Red bars appear on the requests chart, and Failed rises.', 'The slowness is gone, because the service gives up at 100 ms.', 'Open a failed trace: the io.read bar is red and ends at about 100 ms.'],
      means: 'A timeout trades slowness for errors. It protects the worker, but those users now get an error instead of a late answer.' },
    { title: 'Add retries: a retry storm', cfg: { rate: 14, stallPct: 60, stallMs: 400, timeoutMs: 250, retries: 3 },
      do: 'Most reads now stall past the timeout, and each failed read is retried up to 3 times. Wait 15 to 20 seconds.',
      look: ['Latency climbs from milliseconds to seconds, even for requests that never use the database.', 'Queue wait grows, and the status line says requests are queuing.', 'Open the slowest trace: a long gray queue.wait bar, then several io.read bars.'],
      means: 'The worker is busy retrying slow reads, so every new request waits behind them. Retries added work to a system that was already struggling.' },
    { title: 'Fix it by failing fast', cfg: { rate: 14, stallPct: 60, stallMs: 400, timeoutMs: 250, retries: 0 },
      do: 'The retries go back to 0. This changes the run in progress, so you will see the recovery.',
      look: ['Queue wait falls back towards 0 within a few seconds, and latency drops.', 'Failed stays high, because the database is still stalling.', 'The dashed marker on the charts shows the moment of the change.'],
      means: 'Giving up quickly kept the worker free, so the healthy requests recovered. The failures are real, but they no longer spread to everyone else.' },
    { title: 'Run out of memory', fresh: true, cfg: { memMB: 2, leakKB: 48, allocKB: 64, hitPct: 100 },
      do: 'Each request keeps 48 KB and the limit is 2 MB. Wait about 15 seconds.',
      look: ['The memory chart climbs to the dashed line, drops, and repeats.', 'Failed rises only while memory is at the limit.', 'Open a failed trace: the alloc.buffer bar is red with an out-of-memory event.'],
      means: 'The service leaks until it cannot allocate, then it resets itself, much like a container being restarted. Raise the limit or set the leak to 0 and the failures stop.' },
    { title: 'Starve the CPU', fresh: true, cfg: { rate: 25, cpuPct: 12 },
      do: 'The compute steps run at 12% speed while 25 requests a second arrive.',
      look: ['Latency climbs steadily and queue wait reaches seconds.', 'In the flamegraph, queue.wait is the widest bar. The request itself is a small share.', 'Raise the CPU speed a step at a time and find where the queue stops growing.'],
      means: 'Each request now takes longer than the gap between arrivals, so the queue grows without limit. The service is slow because it is overloaded, not because any single step is broken.' },
    { title: 'Switch to the frame loop', fresh: true, cfg: { workload: 'frames' },
      do: 'A particle simulation in WebAssembly now runs at 60 frames a second.',
      look: ['Frames per second is about 60, and late frames are about 0%.', 'Median frame time is a fraction of the 16.7 ms budget.', 'Open a frame in section 4: a physics bar (WebAssembly) and a draw bar.'],
      means: 'Every frame has to fit in 16.7 ms. The healthy case uses about a third of that, which leaves room for trouble.' },
    { title: 'Add jank', cfg: { workload: 'frames', jankPct: 15, jankMs: 40 },
      do: 'About one frame in seven is now blocked for 40 ms.',
      look: ['The median frame time stays low, but the p95 jumps to about 40 ms.', 'Late frames rise to roughly 15% to 20%.', 'Open a late frame: a jank.injected bar fills most of it.'],
      means: 'The average frame rate still looks fine, but the picture stutters. This is why a frame-time percentile is more honest than frames per second.' },
    { title: 'Throttle the CPU', cfg: { workload: 'frames', jankPct: 0, cpuPct: 30 },
      do: 'The jank is off and the simulation now gets 30% of the CPU.',
      look: ['Every frame is late, and frames per second settles at about 30 or 20.', 'The physics bar is about three times longer than before.'],
      means: 'Now every frame is too slow, not just a few. The display can only show a new frame on a refresh, so the rate snaps to 30, 20 or 15 instead of falling smoothly.' },
  ];

  // ---------- the status line ----------
  // s: { running, wl, n, secs, p50, p95, errPct, qw, memPct, oomN, restartN, retryN, timeoutN, ioErrN, stallN,
  //      jankN, fps, latePct, cfg }
  function diagnose(s) {
    const c = s.cfg;
    if (!s.running && !s.n) return { level: 'idle', head: 'Not running', body: 'Pick a scenario above, or press Start, and this line will explain in plain words what is happening.', tip: '' };
    if (s.n < 5 || s.secs < 2.5) return { level: 'idle', head: 'Warming up', body: 'Collecting the first few seconds of data. This line will fill in shortly.', tip: '' };

    if (s.wl === 'frames') {
      const budget = 100 * s.p50 / (1000 / 60);
      if (s.fps >= 55 && s.latePct < 5) {
        return { level: 'good', head: 'Smooth',
          body: 'About ' + Math.round(s.fps) + ' frames a second. A typical frame takes ' + ms(s.p50) + ', about ' + Math.round(budget) + '% of the 16.7 ms available.',
          tip: 'This is your reference. Now add jank or lower the CPU speed and compare.' };
      }
      if (c.jankPct > 0 && s.jankN > 0 && s.p50 < 14) {
        const skipped = Math.max(1, Math.floor((s.p50 + c.jankMs) / (1000 / 60)));
        return { level: 'warn', head: 'Stutter',
          body: 'Most frames are quick (the median is ' + ms(s.p50) + '), but ' + pc(s.latePct) + ' of frames hit a ' + c.jankMs + ' ms pause and skip about ' + skipped + ' screen refreshes. The frame rate averages ' + Math.round(s.fps) + ' a second, which looks acceptable while the picture visibly stutters.',
          tip: 'Look at the late frames, not the average. Open a late frame in section 4 and find the jank.injected bar.' };
      }
      if (s.p50 > 1000 / 60) {
        return { level: 'bad', head: 'Every frame is too slow',
          body: 'A typical frame takes ' + ms(s.p50) + ', and only 16.7 ms is available at 60 frames a second. Every frame misses at least one refresh, so the display settles at about ' + Math.round(s.fps) + ' frames a second.' +
            (c.cpuPct < 100 ? ' The CPU is limited to ' + c.cpuPct + '%, so the physics step takes about ' + (100 / c.cpuPct).toFixed(1) + ' times longer.' : ' ' + c.particles + ' particles is more than this machine can move in time.'),
          tip: c.cpuPct < 100 ? 'Raise the CPU speed to see the frame rate come back.' : 'Lower the particle count until frames fit in the budget.' };
      }
      return { level: 'warn', head: 'Some frames are late',
        body: pc(s.latePct) + ' of frames missed a screen refresh and the rate is ' + Math.round(s.fps) + ' a second. A typical frame takes ' + ms(s.p50) + ' and the slower ones ' + ms(s.p95) + '.',
        tip: 'Open a late frame in section 4 and find its longest bar.' };
    }

    // request handler
    if (s.oomN > 0 || (s.memPct >= 0.95 && s.errPct > 0)) {
      return { level: 'bad', head: 'Out of memory',
        body: pc(s.errPct) + ' of requests failed because the service ran out of memory. Memory is at ' + Math.round(s.memPct * 100) + '% of the ' + c.memMB + ' MB limit. ' +
          (c.leakKB > 0 ? 'Each request keeps ' + c.leakKB + ' KB that is never released, so memory climbs until it reaches the limit.' : 'Each request needs a ' + c.allocKB + ' KB buffer, which is large for this limit.') +
          (s.restartN > 0 ? ' After repeated failures the workload reset itself ' + s.restartN + ' time' + (s.restartN > 1 ? 's' : '') + ' in this window, which is why failures pause and then start again.' : ''),
        tip: 'Raise the memory limit, or set "Kept per request" to 0, and watch the failures stop.' };
    }
    if (s.qw >= 100) {
      let cause;
      if (s.retryN + s.timeoutN > 0) cause = 'The worker is stuck on slow database reads (' + s.timeoutN + ' timed out and ' + s.retryN + ' retries in the last 5 seconds). It can only do one thing at a time, so everything behind them waits.';
      else if (c.cpuPct < 100) cause = 'The worker is running at ' + c.cpuPct + '% speed, so each request takes longer than the ' + Math.round(1000 / c.rate) + ' ms between arrivals and the line keeps growing.';
      else if (s.stallN > 0) cause = 'Stalled database reads hold the worker, and new requests wait behind them.';
      else cause = 'Requests arrive (' + c.rate + ' a second) faster than the worker can finish them.';
      return { level: 'bad', head: 'Requests are queuing',
        body: 'Requests wait ' + ms(s.qw) + ' on average before any work starts, so a typical request takes ' + ms(s.p50) + '. ' + cause,
        tip: s.retryN + s.timeoutN > 0 ? 'Set Retries to 0 and the queue should drain within a few seconds.' : c.cpuPct < 100 ? 'Raise the CPU speed or lower the request rate and watch the queue drain.' : 'Lower the request rate and watch the queue drain.' };
    }
    if (s.errPct >= 1) {
      let cause;
      if (s.timeoutN > 0) cause = 'Database reads take longer than the ' + c.timeoutMs + ' ms timeout, so the service gives up on them (' + s.timeoutN + ' timeouts)' + (c.retries > 0 ? ' after ' + c.retries + ' retr' + (c.retries > 1 ? 'ies' : 'y') + '.' : '.');
      else if (s.ioErrN > 0) cause = s.ioErrN + ' database reads failed outright' + (c.retries > 0 ? ', even with ' + c.retries + ' retr' + (c.retries > 1 ? 'ies' : 'y') + '.' : ', and with no retries the request fails.');
      else cause = 'Open a failed trace in section 4 to see which step failed.';
      return { level: s.errPct >= 10 ? 'bad' : 'warn', head: 'Some requests are failing',
        body: pc(s.errPct) + ' of requests failed. ' + cause,
        tip: s.timeoutN > 0 ? 'Raise the timeout above the stall length and the failures turn back into slow successes.' : 'Try adding a retry and see whether it helps or just adds time.' };
    }
    if (s.p95 >= Math.max(40, 3 * s.p50)) {
      return { level: 'warn', head: 'A slow tail',
        body: 'A typical request takes ' + ms(s.p50) + ', but 1 in 20 takes ' + ms(s.p95) + ' or more. ' +
          (s.stallN > 0 ? 'Stalled database reads (' + c.stallPct + '% of reads, ' + c.stallMs + ' ms longer) cause this. An average would hide it, which is why the p95 matters.' : c.cpuPct < 100 ? 'The CPU is limited to ' + c.cpuPct + '%, which stretches the computing steps.' : 'Open the slowest trace in section 4 to see which step is long.'),
        tip: 'Open the slowest trace and look for the long bar.' };
    }
    if (c.cpuPct < 100 && s.p50 > 8) {
      return { level: 'warn', head: 'The computing steps are slower',
        body: 'The CPU is limited to ' + c.cpuPct + '%, so parse and render take about ' + (100 / c.cpuPct).toFixed(1) + ' times longer than at full speed. A typical request takes ' + ms(s.p50) + '. There is no queue yet, but there is less room before there is one.',
        tip: 'Raise the request rate and see how little it takes to tip over.' };
    }
    return { level: 'good', head: 'Healthy',
      body: 'A typical request takes ' + ms(s.p50) + ' and the slow ones ' + ms(s.p95) + '. Nothing is failing, requests are not waiting in a queue, and memory is at ' + Math.round(s.memPct * 100) + '% of the limit.',
      tip: 'This is your reference. Now break something and compare.' };
  }

  root.ChaosGuide = { KNOBS, CHARTS, GLOSSARY, EXPECT, TOUR, diagnose };
})(typeof self !== 'undefined' ? self : this);
