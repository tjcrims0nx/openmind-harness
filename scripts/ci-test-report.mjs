// Save numeric outcomes only. Assertion messages, paths and fixture data can be sensitive.
export default async function* report(events) {
  const counts = {passed: 0, failed: 0, skipped: 0, todo: 0};
  for await (const {type, data} of events) {
    if (type !== 'test:pass' && type !== 'test:fail') continue;
    if (data.details?.type === 'suite') continue;
    if (data.skip) counts.skipped++;
    else if (data.todo) counts.todo++;
    else if (type === 'test:fail') counts.failed++;
    else counts.passed++;
  }
  yield JSON.stringify({commit: process.env.GITHUB_SHA, ...counts}) + '\n';
}
