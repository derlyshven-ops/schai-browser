'use strict';

const { EventEmitter } = require('events');

let seq = 1;
/** @type {Map<string, any>} */
const jobs = new Map();
const bus = new EventEmitter();

function listJobs() {
  return [...jobs.values()].map((j) => ({
    id: j.id,
    title: j.title,
    status: j.status,
    createdAt: j.createdAt,
    updatedAt: j.updatedAt,
    resultPreview: j.resultPreview,
  }));
}

function getJob(id) {
  return jobs.get(id) || null;
}

function createJob({ title, prompt }) {
  const id = `bg-${seq++}`;
  const job = {
    id,
    title: title || 'Background agent',
    prompt: String(prompt || ''),
    status: 'queued',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    logs: [],
    resultPreview: '',
  };
  jobs.set(id, job);
  bus.emit('update', job);
  return job;
}

function updateJob(id, patch) {
  const job = jobs.get(id);
  if (!job) return null;
  Object.assign(job, patch, { updatedAt: Date.now() });
  if (patch.logLine) {
    job.logs.push(String(patch.logLine));
    delete job.logLine;
  }
  bus.emit('update', job);
  return job;
}

function onUpdate(cb) {
  bus.on('update', cb);
  return () => bus.off('update', cb);
}

module.exports = {
  listJobs,
  getJob,
  createJob,
  updateJob,
  onUpdate,
};
