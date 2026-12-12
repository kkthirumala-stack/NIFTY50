'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { parseBhavcopy, lastCompletedIstWeekday } = require('./rebuild-option-history.js');

const header = 'TradDt,BizDt,Sgmt,Src,FinInstrmTp,FinInstrmId,ISIN,TckrSymb,SctySrs,XpryDt,FininstrmActlXpryDt,StrkPric,OptnTp,FinInstrmNm,OpnPric,HghPric,LwPric,ClsPric,LastPric,PrvsClsgPric,UndrlygPric,SttlmPric,OpnIntrst,ChngInOpnIntrst,TtlTradgVol';

test('extracts traded NIFTY option closes and underlying spot from NSE UDiFF rows', () => {
  const csv = [
    header,
    '2024-01-02,2024-01-02,FO,NSE,STO,1,,NIFTY,,2024-01-25,2024-01-25,21500.00,CE,NIFTY24JAN21500CE,100,110,90,105.25,105,100,21650.5,105,100,10,25',
    '2024-01-02,2024-01-02,FO,NSE,STO,2,,NIFTY,,2024-01-25,2024-01-25,21500.00,PE,NIFTY24JAN21500PE,0,0,0,0,0,0,21650.5,0,0,0,0',
    '2024-01-02,2024-01-02,FO,NSE,STO,3,,BANKNIFTY,,2024-01-25,2024-01-25,45000.00,CE,BANKNIFTY24JAN45000CE,100,110,90,105,105,100,45000,105,100,10,25',
    '2024-01-02,2024-01-02,FO,NSE,STO,4,,NIFTY,,2024-01-25,2024-01-25,21550.00,CE,NIFTY24JAN21550CE,100,110,90,,100,100,21650.5,105,100,10,25'
  ].join('\n');

  assert.deepEqual(parseBhavcopy(Buffer.from(csv), '2024-01-02'), {
    date: '2024-01-02',
    spot: 21650.5,
    quotes: [{ expiry: '2024-01-25', strike: 21500, type: 'CE', close: 105.25, volume: 25 }],
    iv: { ce: null, pe: null, avg: null }
  });
});

test('lastCompletedIstWeekday excludes today before 18:00 IST and weekends', () => {
  // 2026-12-11 is a Friday. 10:00 UTC = 15:30 IST (before publication) -> Thursday 10 Dec.
  assert.equal(lastCompletedIstWeekday(new Date('2026-12-11T10:00:00Z')), '2026-12-10');
  // 13:00 UTC = 18:30 IST (after publication) -> today.
  assert.equal(lastCompletedIstWeekday(new Date('2026-12-11T13:00:00Z')), '2026-12-11');
  // Saturday 2026-12-12 13:00Z (18:30 IST) -> Friday 11 Dec.
  assert.equal(lastCompletedIstWeekday(new Date('2026-12-12T13:00:00Z')), '2026-12-11');
});
