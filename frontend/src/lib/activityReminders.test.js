import { describe, expect, it, vi } from 'vitest';
import { alertsDue, reminderLog, requestAlerts, reviewKey } from './activityReminders.js';

const now = 1800000000000;
const input = {transactionId:'ad'.repeat(32), index:0};
const spend = {id:'31'.repeat(32),u:{tx:{inputs:[input,{...input,index:1}]}}};
const signer = '32'.repeat(32);
const key = (who = signer, index = 0, optional = false) => reviewKey(who, spend, [{input:index, optional}]);
const row = {expiry:now+300000,reminderKey:key(),id:spend.id};
function environment(permission) {
  let value = '';
  const Notification = vi.fn(function Notification(){});
  Notification.permission = permission;
  Notification.requestPermission = vi.fn(async () => 'denied');
  return {Notification, document:{visibilityState:'visible'}, localStorage:{getItem:()=>value,setItem:(_,text)=>{value=text;}}};
}

describe('local expiry reminders', () => {
  it('binds account, input, request and approval scope, including a reordered set of missing slots', () => {
    expect(new Set([key(), key('ab'.repeat(32)), key(signer,1), key(signer,0,true)])).toHaveLength(4);
    const slots = [{input:0},{input:1}];
    expect(reviewKey(signer,spend,slots)).toEqual(reviewKey(signer,spend,[...slots].reverse()));
    expect(key()).not.toBe(reviewKey(signer,{...spend,id:'bb'.repeat(32)},[{input:0}]));
  });
  it('denial and duplicate replay give one in-app alert until dismissed, without hiding the actionable row', async () => {
    const env = environment('default');
    const log = reminderLog(env);
    const rows = alertsDue([row,row],now,5);
    expect(env.Notification.requestPermission).not.toHaveBeenCalled();
    expect(await requestAlerts(env)).toBe('denied');
    expect(log.notify(row,now)).toBe(false);
    expect(env.Notification).not.toHaveBeenCalled();
    expect(log.active(rows,now)).toEqual([row]);
    log.dismiss(row,now);
    expect(reminderLog(env).active(rows,now)).toEqual([]);
    expect(log.active([{...row,reminderKey:key(signer,1)}],now)).toHaveLength(1);
    expect(rows[0].id).toBe(spend.id);
  });
  it('prevents stale or premature alerts on return and handles unavailable local storage', async () => {
    const env = { get localStorage() { throw Error('unavailable'); } };
    expect(await requestAlerts(env)).toBe('unavailable');
    const log = reminderLog(env);
    log.dismiss(row,now);
    expect(log.active([row],now)).toEqual([]);
    for (const [at,lead] of [[now-1,5],[row.expiry,5],[now,0],[now,999]]) expect(alertsDue([row],at,lead)).toEqual([]);
  });
  it('never sends in the background and suppresses repeated generic system alerts across reloads', () => {
    const env=environment('granted');
    env.document.visibilityState='hidden';
    reminderLog(env).notify(row,now);
    expect(env.Notification).not.toHaveBeenCalled();
    env.document.visibilityState='visible';
    for(let i=0;i<3;i++)reminderLog(env).notify(row,now);
    expect(env.Notification).toHaveBeenCalledOnce();
    expect(JSON.stringify(env.Notification.mock.calls)).toBe('[["Covex",{"body":"Open My activity to review a pending request.","tag":"covex-review"}]]');
    const saved=env.localStorage.getItem();
    for(const text of [signer,spend.id,input.transactionId])expect(saved).not.toContain(text);
  });
});
