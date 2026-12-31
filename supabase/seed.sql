-- SAMPLE DATA. Replace with the institute's approved details before launch.
insert into exam_cycles (id, title, year, institute_name, roll_prefix, fee_paise, eligibility_rules, syllabus, instructions,
  refund_policy, privacy_notice, contact_email, contact_phone, status)
values ('00000000-0000-0000-0000-000000002027', 'Entrance Examination 2027', 2027, 'Sample Institute', 'INST', 50000,
  'Candidates who have completed Class 12 or equivalent may apply.',
  'Quantitative aptitude, logical reasoning, English and general awareness.',
  'Bring a valid photo ID and your admit card. Arrive before the reporting time. Electronic devices are not permitted.',
  'Sample policy: the fee is refundable only if the institute cancels the examination.',
  'Sample notice: your details are used only to conduct this examination and are deleted after the retention period.',
  'exams@example.com', '+91 00000 00000', 'open');

insert into exam_slots (exam_cycle_id, exam_date, session, reporting_time, venue, capacity)
select '00000000-0000-0000-0000-000000002027', d::date, 'Morning', '09:00 AM', 'Sample Institute, Main Block', 100
from unnest(array['2027-01-10','2027-01-11','2027-01-12','2027-01-13']) d;

insert into questions (exam_cycle_id, prompt, options, correct_index)
select '00000000-0000-0000-0000-000000002027', q, o::jsonb, i from (values
  ('What is 15% of 200?', '["15","30","45","60"]', 1),
  ('Which number comes next: 2, 4, 8, 16, ?', '["18","24","32","64"]', 2),
  ('Choose the correct spelling.', '["Recieve","Receive","Receve","Receeve"]', 1),
  ('A train covers 120 km in 2 hours. Its speed is:', '["40 km/h","50 km/h","60 km/h","80 km/h"]', 2),
  ('Which is the largest planet in the solar system?', '["Earth","Saturn","Jupiter","Neptune"]', 2),
  ('The opposite of "scarce" is:', '["Rare","Abundant","Small","Weak"]', 1),
  ('What is the square root of 144?', '["10","11","12","14"]', 2),
  ('If all roses are flowers and this is a rose, then it is:', '["A flower","A tree","Not a flower","Unknown"]', 0),
  ('How many minutes are there in 2.5 hours?', '["120","130","150","180"]', 2),
  ('Which of these is a prime number?', '["9","15","21","23"]', 3)
) v(q, o, i);
