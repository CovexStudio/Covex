import {it,expect} from 'vitest';
import {refreshingActivity,activityResult} from './activityCenter.js';
it.each([0n,125100000n])('A3b · preserves a dated %s reading only as stale and drops obsolete requests',data=>{
  const first={balance:{data,at:2000},events:{data:[1]},reviews:{data:[2]}};
  const refreshing=refreshingActivity(first);
  expect(refreshing).toEqual({balance:{data,at:2000,refreshing:true}});
  const failed=activityResult(refreshing,'balance',{failed:true});
  expect(failed).toEqual({balance:{data,at:2000,failed:true}});
  expect(activityResult(refreshingActivity(failed),'balance',{failed:true})).toEqual(failed);
  expect(activityResult(refreshingActivity(failed),'balance',{data:1n,at:3000})).toEqual({balance:{data:1n,at:3000}});
});
it('no reading can appear on an initial failed check',()=>{
  expect(activityResult({},'balance',{failed:true})).toEqual({balance:{failed:true}});
  expect(refreshingActivity({balance:{failed:true}})).toEqual({});
});
