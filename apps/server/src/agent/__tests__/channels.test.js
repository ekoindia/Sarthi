'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { eligibleChannels, selectChannel } = require('../domain/channels');
const { me, business } = require('./fixtures');

test('eligibility = consent ∩ business-ceiling ∩ contactable, in intrusion order', () => {
  const partner = me({ call_opt_in: false, email: null }); // no email address, call not consented
  const chans = eligibleChannels(partner, business());
  assert.deepEqual(chans, ['sms', 'whatsapp']);
});

test('business channel ceiling removes a channel even when the partner consents to it', () => {
  const partner = me({ call_opt_in: true });
  const chans = eligibleChannels(partner, business({ default_channels_allowed: ['sms', 'whatsapp'] }));
  assert.ok(!chans.includes('call'), 'call disabled business-wide');
  assert.ok(!chans.includes('email'));
});

test('a hard channel_restriction strips the named channel from the candidate set', () => {
  const chans = eligibleChannels(me(), business(), new Set(['whatsapp']));
  assert.deepEqual(chans, ['sms', 'email']);
});

test('routine on_track nudge takes the least-intrusive eligible channel', () => {
  const ch = selectChannel(['sms', 'whatsapp', 'email'], {
    paceStatus: 'on_track', daysRemainingFraction: 0.8, channelsUsedThisWindow: new Set(),
  });
  assert.equal(ch, 'sms');
});

test('at_risk + short time steps UP one level (sms → whatsapp), not to the most intrusive', () => {
  const ch = selectChannel(['sms', 'whatsapp', 'email'], {
    paceStatus: 'at_risk', daysRemainingFraction: 0.1, escalationDaysFraction: 0.2,
    channelsUsedThisWindow: new Set(),
  });
  assert.equal(ch, 'whatsapp');
});

test('a channel already used this fatigue window is skipped for rotation', () => {
  const ch = selectChannel(['sms', 'whatsapp', 'email'], {
    paceStatus: 'on_track', channelsUsedThisWindow: new Set(['sms']),
  });
  assert.equal(ch, 'whatsapp');
});

test('preferred_channel is honored for a routine nudge when eligible', () => {
  const ch = selectChannel(['sms', 'whatsapp', 'email'], {
    paceStatus: 'on_track', preferredChannel: 'whatsapp', channelsUsedThisWindow: new Set(),
  });
  assert.equal(ch, 'whatsapp');
});

test('call is never a default even under escalation when a lower channel is available', () => {
  const ch = selectChannel(['sms', 'whatsapp', 'call'], {
    paceStatus: 'missed', daysRemainingFraction: 0.05, escalationDaysFraction: 0.2,
    channelsUsedThisWindow: new Set(),
  });
  assert.notEqual(ch, 'call');
});

test('call is selected only when it is the sole eligible channel', () => {
  const ch = selectChannel(['call'], {
    paceStatus: 'missed', daysRemainingFraction: 0.05, escalationDaysFraction: 0.2,
    urgencyRaised: true, channelsUsedThisWindow: new Set(),
  });
  assert.equal(ch, 'call');
});
