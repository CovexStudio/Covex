import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { ChessHallProvider, ChessHallLobby } from '../ChessHall.jsx';
import { TttHallProvider, TttHallLobby } from '../TicTacToeHall.jsx';
import Raffle from '../../pages/Raffle.jsx';
import { reviewedHallScore } from '../useHallClock.js';

const apps = vi.hoisted(() => ({ read:vi.fn(), sign:vi.fn(), connect:vi.fn(), send:vi.fn() }));
vi.mock('../composer/useNowDaa.js', () => ({ default:apps.read }));
vi.mock('../WalletContext', () => ({
  useWallet:() => ({ signTransactionInputs:apps.sign, connect:apps.connect }),
  getCurrentNetwork:() => 'mainnet',
}));
vi.mock('../../wallet/core/broadcast.js', () => ({ broadcastTransaction:apps.send }));
vi.mock('../EventChrome.jsx', () => ({default:() => null}));

const live = () => ({state:'live',network:'mainnet',nowDaa:56789,fetchedAtMs:Date.now(),expiresAt:Date.now()+1000});
const render = page => renderToStaticMarkup(<MemoryRouter>{page}</MemoryRouter>);

describe.each([
  ['chess', 4000, () => <ChessHallProvider><ChessHallLobby/></ChessHallProvider>],
  ['grid', 4000, () => <TttHallProvider><TttHallLobby/></TttHallProvider>],
  ['draw', 15000, () => <Raffle/>],
])('%s chain status', (name, interval, page) => {
  beforeEach(() => {
    vi.stubGlobal('window', {location:{search:''}});
    vi.clearAllMocks();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    expect(apps.sign).not.toHaveBeenCalled();
    expect(apps.connect).not.toHaveBeenCalled();
    expect(apps.send).not.toHaveBeenCalled();
  });

  it('uses the mainnet observation and preserves the refresh cadence', () => {
    apps.read.mockReturnValue(live());
    expect(render(page())).toContain((56789).toLocaleString());
    expect(apps.read).toHaveBeenCalledWith(true,'mainnet',interval);
  });

  it('shows why a clock stopped and cannot label an expired score as live', () => {
    apps.read.mockReturnValue({state:'unavailable',reason:'Last successful node read 19 seconds ago.'});
    expect(render(page())).toContain('Last successful node read 19 seconds ago.');
    apps.read.mockReturnValue({...live(),expiresAt:Date.now()-1});
    const html = render(page());
    expect(html).not.toContain((56789).toLocaleString());
    expect(html).toContain('Checking the chain');
  });
});

describe('a table review held across a wallet prompt', () => {
  const started = { state:'live', network:'mainnet', nowDaa:56789, fetchedAtMs:1000, expiresAt:5000 };
  const advanced = { ...started, nowDaa:56795, fetchedAtMs:3000, expiresAt:7000 };

  it('keeps the original score through an ordinary advance and expires on the earlier deadline', () => {
    expect(reviewedHallScore(started, advanced, 'mainnet', 5000)).toBe(56789);
    expect(() => reviewedHallScore(started, advanced, 'mainnet', 5001)).toThrow('expired');
    expect(() => reviewedHallScore(started, {...advanced,expiresAt:4000}, 'mainnet', 4001)).toThrow('expired');
  });

  it.each([null, {state:'unavailable'}, {...advanced,nowDaa:56788}, {...advanced,network:'other'}])(
    'blocks a response after the table unmounted or the tip was replaced by %j', latest => {
      expect(() => reviewedHallScore(started, latest, 'mainnet', 4500)).toThrow('changed');
    });

  it('refuses a switch or clock rollback before the next render', () => {
    expect(() => reviewedHallScore(started, advanced, 'other', 4000)).toThrow('changed');
    expect(() => reviewedHallScore(started, advanced, 'mainnet', 2800)).toThrow('changed');
  });
});
