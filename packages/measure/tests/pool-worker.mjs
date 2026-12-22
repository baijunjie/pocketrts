process.on('message', ({ job, seeds, requestId }) => {
  if (job === 'hang') return;
  const samples = seeds.map(seed => [process.pid, job, seed]);
  if (job === 'sparse') {
    delete samples[0];
    samples.forEach = 5;
  }
  if (job === 'short') samples.pop();
  if (job === 'late') requestId--;
  process.send({ requestId, samples });
});
