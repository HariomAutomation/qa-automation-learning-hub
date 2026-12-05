-- Deterministic Seed Data for QA Automation Engineer Learning Hub Sandbox

-- 1. Vehicles
INSERT INTO vehicles (id, name, category, daily_rate_inr, transmission, seats, available) VALUES
  ('veh-sedan-01', 'Honda City ZX', 'Sedan', 2200, 'Automatic', 5, 1),
  ('veh-suv-02', 'Mahindra XUV700', 'SUV', 3600, 'Automatic', 7, 1),
  ('veh-ev-03', 'Tata Nexon EV Max', 'EV', 2800, 'Automatic', 5, 1),
  ('veh-maint-04', 'Toyota Innova Hycross', 'SUV', 4100, 'Hybrid', 7, 0);

-- 2. Rental Bookings
INSERT INTO rental_bookings (
  booking_id, vehicle_id, customer_name, days, include_insurance, promo_code,
  base_fare_inr, insurance_fee_inr, discount_inr, total_inr, status, created_at
) VALUES
  ('BK-1001', 'veh-sedan-01', 'Aarav Sharma', 3, 1, 'SAVE10', 6600, 1050, 660, 6990, 'CONFIRMED', '2026-12-01T09:30:00Z'),
  ('BK-1002', 'veh-suv-02', 'Neha Verma', 2, 0, '', 7200, 0, 0, 7200, 'CONFIRMED', '2026-12-02T11:15:00Z'),
  ('BK-1003', 'veh-ev-03', 'Rohan Gupta', 1, 1, '', 2800, 350, 0, 3150, 'CANCELLED', '2026-12-03T14:45:00Z');

-- 3. Rental Payments
INSERT INTO rental_payments (payment_id, booking_id, amount_inr, payment_method, payment_status, paid_at) VALUES
  ('PAY-5001', 'BK-1001', 6990, 'UPI', 'CAPTURED', '2026-12-01T09:31:00Z'),
  ('PAY-5002', 'BK-1002', 7200, 'CARD', 'CAPTURED', '2026-12-02T11:16:00Z'),
  ('PAY-5003', 'BK-1003', 3150, 'CORP_GST', 'REFUNDED', '2026-12-03T15:00:00Z');

-- 4. Banking Letter of Credit Applications
INSERT INTO lc_applications (
  lc_id, applicant_name, beneficiary_name, issuing_bank, currency, amount_minor,
  tolerance_pct, incoterm, expiry_date, kyc_verified, status, version, created_at, updated_at
) VALUES
  ('LC-2026-001', 'Apex Auto Exports', 'EuroParts GmbH', 'Federal Bank', 'EUR', 2500000, 5.0, 'CIF', '2027-06-30', 1, 'SUBMITTED', 1, '2026-11-20T08:00:00Z', '2026-11-20T08:15:00Z'),
  ('LC-2026-002', 'Bharat Solar Ltd', 'Nippon Cells KK', 'Federal Bank', 'USD', 5000000, 0.0, 'FOB', '2027-08-15', 0, 'UNDER_VERIFICATION', 1, '2026-11-22T10:00:00Z', '2026-11-23T09:30:00Z'),
  ('LC-2026-003', 'Deccan Pharma Pvt', 'MedSupply UK', 'Federal Bank', 'USD', 1800000, 2.5, 'CIF', '2027-05-20', 1, 'APPROVED', 2, '2026-11-15T07:45:00Z', '2026-11-28T16:20:00Z'),
  ('LC-2026-004', 'Noida Textiles', 'Gulf Retail LLC', 'Federal Bank', 'INR', 125000000, 0.0, 'EXW', '2027-04-10', 1, 'SETTLED', 1, '2026-11-01T06:30:00Z', '2026-11-29T17:00:00Z');

-- 5. LC Amendments
INSERT INTO lc_amendments (
  amendment_id, lc_id, amendment_no, previous_amount_minor, new_amount_minor, reason, approved_by, created_at
) VALUES
  ('AMD-9001', 'LC-2026-003', 1, 1500000, 1800000, 'Freight surcharge update', 'TradeDesk Officer', '2026-11-25T12:10:00Z');

-- 6. LC Audit Logs
INSERT INTO lc_audit_logs (lc_id, action, actor_role, from_status, to_status, details, logged_at) VALUES
  ('LC-2026-001', 'CREATE', 'APPLICANT', NULL, 'DRAFT', 'Initial LC draft created for EuroParts GmbH', '2026-11-20T08:00:00Z'),
  ('LC-2026-001', 'SUBMIT', 'APPLICANT', 'DRAFT', 'SUBMITTED', 'Submitted to Federal Bank trade desk', '2026-11-20T08:15:00Z'),
  ('LC-2026-002', 'SUBMIT', 'APPLICANT', 'DRAFT', 'SUBMITTED', 'Initial solar cell import LC submitted', '2026-11-22T10:00:00Z'),
  ('LC-2026-002', 'VERIFY_START', 'COMPLIANCE_OFFICER', 'SUBMITTED', 'UNDER_VERIFICATION', 'Queued for pending KYC verification', '2026-11-23T09:30:00Z'),
  ('LC-2026-003', 'AMEND', 'TRADE_OFFICER', 'SUBMITTED', 'AMENDED', 'Amount increased from 1500000 to 1800000: Freight surcharge update', '2026-11-25T12:10:00Z'),
  ('LC-2026-003', 'APPROVE', 'CREDIT_MANAGER', 'AMENDED', 'APPROVED', 'KYC verified and credit limit approved', '2026-11-28T16:20:00Z'),
  ('LC-2026-004', 'APPROVE', 'CREDIT_MANAGER', 'UNDER_VERIFICATION', 'APPROVED', 'Domestic INR LC approved', '2026-11-18T11:00:00Z'),
  ('LC-2026-004', 'SETTLE', 'SETTLEMENT_DESK', 'APPROVED', 'SETTLED', 'Documents negotiated and LC settled in full', '2026-11-29T17:00:00Z');

-- 7. RealPage Properties
INSERT INTO properties (
  property_id, title, city, property_type, monthly_rent_inr, security_deposit_inr, maintenance_fee_inr, status
) VALUES
  ('PROP-101', 'Emerald Residency 3BHK', 'Noida', 'Residential', 28000, 56000, 2800, 'AVAILABLE'),
  ('PROP-102', 'TechPark Suite 402', 'Noida', 'Commercial', 65000, 195000, 6000, 'AVAILABLE'),
  ('PROP-103', 'Indiranagar Loft 2BHK', 'Bengaluru', 'Residential', 38000, 114000, 3500, 'OCCUPIED'),
  ('PROP-104', 'Whitefield Innovation Hub', 'Bengaluru', 'Commercial', 92000, 276000, 8500, 'AVAILABLE'),
  ('PROP-105', 'Bandra Sea-View Studio', 'Mumbai', 'Residential', 55000, 165000, 5000, 'RESERVED');

-- 8. RealPage Property Agents
INSERT INTO property_agents (agent_id, full_name, email, rera_license, verified, created_at) VALUES
  ('AGT-01', 'Vikram Malhotra', 'vikram.malhotra@realpage-demo.in', 'RERA-UP-1001', 1, '2026-10-01T09:00:00Z'),
  ('AGT-02', 'Ananya Rao', 'ananya.rao@realpage-demo.in', 'RERA-KA-2044', 1, '2026-10-12T10:30:00Z'),
  ('AGT-03', 'Kabir Deshmukh', 'kabir.deshmukh@realpage-demo.in', 'RERA-MH-3099', 0, '2026-11-05T14:00:00Z');

-- 9. Tour Schedules
INSERT INTO tour_schedules (schedule_id, property_id, agent_id, prospect_name, slot_iso, status, created_at) VALUES
  ('SCH-301', 'PROP-101', 'AGT-01', 'Meera Kapoor', '2026-12-20T10:00:00Z', 'SCHEDULED', '2026-12-01T12:00:00Z'),
  ('SCH-302', 'PROP-102', 'AGT-01', 'Suresh Iyer', '2026-12-20T14:00:00Z', 'SCHEDULED', '2026-12-02T15:30:00Z'),
  ('SCH-303', 'PROP-104', 'AGT-02', 'Priya Nair', '2026-12-21T11:30:00Z', 'COMPLETED', '2026-12-01T16:45:00Z');

-- 10. Lease Ledger
INSERT INTO lease_ledger (
  entry_id, property_id, tenant_name, billing_month, rent_inr, maintenance_inr, late_fee_inr, paid_inr, ledger_status
) VALUES
  ('LED-701', 'PROP-103', 'Arjun Menon', '2026-11', 38000, 3500, 0, 41500, 'PAID'),
  ('LED-702', 'PROP-103', 'Arjun Menon', '2026-12', 38000, 3500, 1000, 25000, 'PARTIAL'),
  ('LED-703', 'PROP-105', 'Kiran Kulkarni', '2026-12', 55000, 5000, 2500, 0, 'OVERDUE'),
  ('LED-704', 'PROP-102', 'Apex Cloud Pvt Ltd', '2026-11', 65000, 6000, 0, 71000, 'PAID');

-- 11. Policy Docs for RAG Groundedness
INSERT INTO policy_docs (doc_id, domain, title, keywords, content) VALUES
  ('POL-REFUND-01', 'car_rental', 'Cancellation & Refund Policy', 'cancel,cancellation,refund,fee,hours', 'Bookings cancelled at least 24 hours before pickup receive a 100% full refund within 5 business days. Cancellations within 24 hours incur a flat Rs. 500 handling fee.'),
  ('POL-PROMO-02', 'car_rental', 'Promo Code & Insurance Rules', 'promo,save10,discount,insurance,deposit,fare', 'Promo code SAVE10 applies a 10% discount on the base rental fare. Zero-depreciation insurance adds a flat Rs. 350 per booking day. Security deposit is Rs. 3,000 refundable at return.'),
  ('POL-LC-03', 'car_rental', 'Trade Compliance & KYC Verification', 'kyc,license,driving,aadhaar,passport,compliance,id', 'Renters must present a valid government Driving License and Aadhaar or Passport during vehicle pickup. Corporate trade-billing accounts require GST verification.'),
  ('POL-BANK-04', 'banking_lc', 'Federal Bank LC KYC & Amendment Compliance', 'letter,credit,lc,amendment,kyc,settled,approved,federal,incoterm,beneficiary', 'Federal Bank Letter of Credit applications require mandatory KYC verification before transitioning to APPROVED or SETTLED. Amendments increment the LC version and cannot be applied after SETTLED or REJECTED status.'),
  ('POL-PROP-05', 'realpage', 'RealPage RERA Agent Verification & Lease Late-Fee Rule', 'rera,agent,realpage,property,tour,schedule,late,ledger,lease', 'Only RERA-verified property agents can schedule prospect tours on RealPage, and duplicate time slots per property are rejected with HTTP 409. Overdue lease ledger balances accrue a monthly late fee.');
