import { expect, it, vi } from 'vitest';
import { watchWorkerReplacement } from './siteWorkerUpdate.js';

function setup() {
  const active = { scriptURL: 'https://local.invalid/sw.js?site=11' };
  const host = { controller:active };
  const registration = Object.assign(new EventTarget(), {active});
  const installing = Object.assign(new EventTarget(), {scriptURL:active.scriptURL,state:'installing'});
  const pause = vi.fn();
  const start = () => watchWorkerReplacement(registration,host,pause);
  const transition = state => {
    installing.state=state;
    registration.installing=null;
    installing.dispatchEvent(new Event('statechange'));
  };
  return {host,registration,installing,pause,start,transition};
}

it('pauses a controlled document for an already waiting worker at the same URL',()=>{
  const {registration,installing,pause,start}=setup();
  registration.waiting=installing;
  start();
  expect(pause).toHaveBeenCalledOnce();
});

it.each([true,false])('observes an install already in progress or discovered later (%s)',inProgress=>{
  const {registration,installing,pause,start,transition}=setup();
  if (inProgress) registration.installing=installing;
  start();
  if (!inProgress) {
    registration.installing=installing;
    registration.dispatchEvent(new Event('updatefound'));
  }
  expect(pause).not.toHaveBeenCalled();
  registration.waiting=installing;
  transition('installed');
  expect(pause).toHaveBeenCalledOnce();
  transition('activated');
  expect(pause).toHaveBeenCalledOnce();
});

it('ignores a failed install and a first visit that has no existing controller',()=>{
  const {host,registration,installing,pause,start,transition}=setup();
  registration.installing=installing;
  start();
  transition('redundant');
  expect(pause).not.toHaveBeenCalled();
  host.controller=null;
  registration.waiting=installing;
  registration.dispatchEvent(new Event('updatefound'));
  expect(pause).not.toHaveBeenCalled();
});
