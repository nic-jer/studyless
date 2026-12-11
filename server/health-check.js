'use strict';

const endpoint = process.argv[2];
const deviceId = process.argv[3];
if (!endpoint || !deviceId) throw new Error('Usage: node health-check.js <https-endpoint> <device-id>');

process.stdin.setEncoding('utf8');
process.stdin.once('data', async (chunk) => {
  const token = chunk.trim();
  if (!token) throw new Error('Device token is required on stdin');
  try {
    const response = await fetch(`${endpoint.replace(/\/+$/, '')}/v1/health`, {
      redirect: 'error',
      headers: { authorization: `Bearer ${token}`, 'x-studyless-device-id': deviceId },
    });
    const body = await response.text();
    process.stdout.write(`${response.status} ${body}\n`);
    if (!response.ok) process.exitCode = 1;
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
});
