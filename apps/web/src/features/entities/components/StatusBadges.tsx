import React from 'react';
import type { BusinessStatus, Channel, GoalStatus, GoalType, MEStatus, PaceStatus } from '../types';

/** Generic Active/Inactive-style pill for Business/MicroEntrepreneur/ProductActivity/Goal status. */
export function ActiveStatusPill({ status }: { status: BusinessStatus | MEStatus | GoalStatus | boolean }) {
  const active = status === true || status === 'active';
  const failedLike = status === 'archived' || status === 'cancelled' || status === 'missed';
  const parkedLike = status === 'suspended' || status === 'inactive' || status === 'paused' || status === 'draft';
  const verifiedLike = status === 'achieved';

  const cls = active
    ? 'efd-st-verified'
    : verifiedLike
    ? 'efd-st-verified'
    : failedLike
    ? 'efd-st-failed'
    : parkedLike
    ? 'efd-st-parked'
    : 'efd-st-parked';

  const label = typeof status === 'boolean' ? (status ? 'Active' : 'Inactive') : labelize(status);

  return (
    <span className={`efd-pill ${cls}`}>
      <span className="efd-pd" />
      {label}
    </span>
  );
}

const PACE_LABEL: Record<PaceStatus, string> = {
  on_track: 'On track',
  at_risk: 'At risk',
  achieved: 'Achieved',
  missed: 'Missed',
};

export function PaceStatusPill({ pace }: { pace: PaceStatus }) {
  const cls =
    pace === 'on_track' || pace === 'achieved' ? 'efd-st-verified' : pace === 'at_risk' ? 'efd-st-parked' : 'efd-st-failed';
  return (
    <span className={`efd-pill ${cls}`}>
      <span className="efd-pd" />
      {PACE_LABEL[pace]}
    </span>
  );
}

export function GoalTypeTag({ type }: { type: GoalType }) {
  return (
    <span className={`efd-tag efd-type-${type === 'monthly_recurring' ? 'monthly' : 'one_time'}`}>
      {type === 'monthly_recurring' ? 'Monthly' : 'One-time'}
    </span>
  );
}

const CHANNEL_LABEL: Record<Channel, string> = {
  sms: 'SMS',
  whatsapp: 'WhatsApp',
  email: 'Email',
  call: 'Call',
};

export function ChannelBadge({ channel }: { channel: Channel }) {
  return <span className={`efd-chanbadge ${channel === 'call' ? 'efd-call' : ''}`}>{CHANNEL_LABEL[channel]}</span>;
}

function labelize(value: string): string {
  return value
    .split('_')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}
