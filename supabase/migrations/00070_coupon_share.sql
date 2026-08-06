-- Coupon share of newly created bookings (last 28 days), per weekly snapshot.
-- Lets the raise-price verdict distinguish organic filling from discount-driven
-- filling: a compressing calendar built on 40% coupon redemptions is a weaker
-- raise signal than one built on full-price demand.
alter table revenue_snapshots add column if not exists coupon_share_pct numeric(5,1);
