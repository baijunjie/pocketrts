import { report } from './measure.ts';

const reports = [4, 8, 16, 32].flatMap(count => [1, 2, 3, 4, 5, 6].map(speed => report(count, speed)));
console.log(JSON.stringify(reports));
