import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  applyAnswer, INITIAL_RATING_PROMPT_STATE, MAX_PROMPTS, MIN_DAYS_SINCE_FIRST_USE, MIN_USE_DAYS, RatingPromptState, recordUse,
  reviewUrl, shouldPrompt, SNOOZE_DAYS,
} from '../client/src/ratingPrompt';

const DAY = 24 * 60 * 60 * 1000;
const start = new Date(2026, 0, 1, 10);
const later = { isFirstSession: false, promptedThisSession: false };

function dayAfterStart(days: number): Date {
  return new Date(start.getTime() + days * DAY);
}

function usedOn(days: readonly number[]): RatingPromptState {
  return days.reduce((state, day) => recordUse(state, dayAfterStart(day)), INITIAL_RATING_PROMPT_STATE);
}

const eligible = usedOn([0, 2, 4, 6, 8]);
const eligibleAt = dayAfterStart(MIN_DAYS_SINCE_FIRST_USE);

describe('rating prompt policy', () => {
  it('counts each calendar day once', () => {
    const state = recordUse(recordUse(INITIAL_RATING_PROMPT_STATE, start), new Date(start.getTime() + 60_000));
    assert.equal(state.useDays, 1);
    assert.equal(state.firstUseAt, start.getTime());
  });

  it('asks once enough days of use and time have passed', () => {
    assert.equal(eligible.useDays, MIN_USE_DAYS);
    assert.equal(shouldPrompt(eligible, later, eligibleAt), true);
  });

  it('never asks in the first session or twice in one session', () => {
    assert.equal(shouldPrompt(eligible, { isFirstSession: true, promptedThisSession: false }, eligibleAt), false);
    assert.equal(shouldPrompt(eligible, { isFirstSession: false, promptedThisSession: true }, eligibleAt), false);
  });

  it('waits for enough days of use and time since first use', () => {
    assert.equal(shouldPrompt(usedOn([0, 1, 2, 3]), later, eligibleAt), false);
    assert.equal(shouldPrompt(eligible, later, dayAfterStart(MIN_DAYS_SINCE_FIRST_USE - 1)), false);
    assert.equal(shouldPrompt(INITIAL_RATING_PROMPT_STATE, later, eligibleAt), false);
  });

  it('stops after rate, star or never', () => {
    for (const answer of ['rate', 'star', 'never'] as const) {
      const state = applyAnswer(eligible, answer, eligibleAt);
      assert.equal(state.done, true);
      assert.equal(shouldPrompt(state, later, dayAfterStart(365)), false);
    }
  });

  it('snoozes after later or a dismissal and gives up after the last prompt', () => {
    for (const answer of ['later', undefined] as const) {
      const snoozed = applyAnswer(eligible, answer, eligibleAt);
      assert.equal(shouldPrompt(snoozed, later, new Date(eligibleAt.getTime() + (SNOOZE_DAYS - 1) * DAY)), false);
      assert.equal(shouldPrompt(snoozed, later, new Date(eligibleAt.getTime() + SNOOZE_DAYS * DAY)), true);
    }
    let state = eligible;
    for (let i = 0; i < MAX_PROMPTS; i += 1) state = applyAnswer(state, 'later', eligibleAt);
    assert.equal(shouldPrompt(state, later, dayAfterStart(365)), false);
  });

  it('points ratings at the store the editor installs from', () => {
    assert.equal(reviewUrl('Visual Studio Code', 'gmm', 'gmm-traefik-vscode'),
      'https://marketplace.visualstudio.com/items?itemName=gmm.gmm-traefik-vscode&ssr=false#review-details');
    for (const fork of ['VSCodium', 'Cursor', 'Windsurf', 'Eclipse Theia']) {
      assert.equal(reviewUrl(fork, 'gmm', 'gmm-traefik-vscode'), 'https://open-vsx.org/extension/gmm/gmm-traefik-vscode/reviews');
    }
  });
});
