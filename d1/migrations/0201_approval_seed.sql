-- 기본 결재 분류/양식 시드(원본 202608050003, 202608060003, 202608060004 의 최종 상태).
-- 고정 id(a0000000-...)를 쓴다. 운영 데이터를 이관할 때는 scripts/migrate/approval.mjs 가 이 id 들을 먼저 지우고
-- 원본 id 로 다시 넣는다(분류/양식 code 가 UNIQUE 라서).

INSERT OR IGNORE INTO approval_categories (id,name,code,description,sort_order,is_active) VALUES
 ('a0000000-0000-4000-8000-000000000001','일반 결재','general','일반 품의와 업무 요청',10,1),
 ('a0000000-0000-4000-8000-000000000002','공통기안','CAT_COMMON','일반 업무 기안 및 공통 품의서',10,1),
 ('a0000000-0000-4000-8000-000000000003','재무/회계','CAT_FINANCE','지출결의서, 예산신청, 비품구입 요청',20,1),
 ('a0000000-0000-4000-8000-000000000004','인사/복무','CAT_HR','휴가신청, 근무 변경, 교육 신청',30,1);

INSERT OR IGNORE INTO approval_templates (id,category_id,name,code,description,document_prefix,settings,is_active) VALUES
 ('a0000000-0000-4000-8000-000000000011','a0000000-0000-4000-8000-000000000001','일반 품의서','GENERAL-REQUEST','목적·금액·희망일을 작성하는 기본 결재 양식','JR','{"recall_policy":"before_first_action","allow_self_approval":false,"line_editable":true}',1),
 ('a0000000-0000-4000-8000-000000000012','a0000000-0000-4000-8000-000000000002','일반 기안서','TPL_DRAFT','기본 업무 보고 및 기안 작성용 양식','DFT','{"allow_self_approval":true,"line_editable":true}',1),
 ('a0000000-0000-4000-8000-000000000013','a0000000-0000-4000-8000-000000000002','품의서','TPL_PROPOSAL','사업 추진, 계약 체결, 소요 예산 품의용 양식','PUM','{"allow_self_approval":true,"line_editable":true}',1),
 ('a0000000-0000-4000-8000-000000000014','a0000000-0000-4000-8000-000000000003','지출결의서','TPL_EXPENSE','법인카드 결제 및 계좌이체 지출 결의용 양식','EXP','{"allow_self_approval":true,"line_editable":true}',1),
 ('a0000000-0000-4000-8000-000000000015','a0000000-0000-4000-8000-000000000004','휴가신청서','TPL_LEAVE','연차, 반차, 공가 등 휴가 신청용 양식','LVA','{"allow_self_approval":true,"line_editable":true}',1);

INSERT OR IGNORE INTO approval_template_versions (id,template_id,version_number,form_schema,line_schema,settings_snapshot,status,published_at) VALUES
 ('a0000000-0000-4000-8000-000000000021','a0000000-0000-4000-8000-000000000011',1,
  '{"fields":[{"field_key":"purpose","label":"품의 목적","type":"textarea","required":true},{"field_key":"amount","label":"예상 금액","type":"number","required":false},{"field_key":"needed_date","label":"희망 처리일","type":"date","required":false}]}',
  '[{"step_order":1,"step_kind":"approval","line_mode":"parallel_required_count","required_count":1,"is_blocking":true,"target_type":"management","target_id":"management"}]',
  '{"recall_policy":"before_first_action","allow_self_approval":false,"line_editable":true}','published',strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 ('a0000000-0000-4000-8000-000000000022','a0000000-0000-4000-8000-000000000012',1,
  '{"fields":[{"field_key":"draft_type","label":"기안 구분","type":"select","required":true,"options":["업무기안","보고서","협조요청","기타"]},{"field_key":"urgency","label":"긴급 여부","type":"select","required":true,"options":["일반","긴급"]}]}',
  '[{"step_order":1,"step_kind":"approval","line_mode":"sequential","target_type":"management","required_count":1,"is_blocking":true}]',
  '{"allow_self_approval":true,"line_editable":true}','published',strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 ('a0000000-0000-4000-8000-000000000023','a0000000-0000-4000-8000-000000000013',1,
  '{"fields":[{"field_key":"proposal_target","label":"품의 목적/대상","type":"text","required":true},{"field_key":"estimated_cost","label":"소요 예상 예산","type":"text","required":false},{"field_key":"expected_effect","label":"기대 효과","type":"textarea","required":false}]}',
  '[{"step_order":1,"step_kind":"approval","line_mode":"sequential","target_type":"management","required_count":1,"is_blocking":true}]',
  '{"allow_self_approval":true,"line_editable":true}','published',strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 ('a0000000-0000-4000-8000-000000000024','a0000000-0000-4000-8000-000000000014',1,
  '{"fields":[{"field_key":"payment_method","label":"결제 방식","type":"select","required":true,"options":["법인카드","계좌이체","현금"]},{"field_key":"total_amount","label":"총 결제 금액(원)","type":"text","required":true},{"field_key":"usage_date","label":"지출 일자","type":"date","required":true},{"field_key":"vendor_name","label":"사용처/거래처명","type":"text","required":true}]}',
  '[{"step_order":1,"step_kind":"approval","line_mode":"sequential","target_type":"management","required_count":1,"is_blocking":true}]',
  '{"allow_self_approval":true,"line_editable":true}','published',strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 ('a0000000-0000-4000-8000-000000000025','a0000000-0000-4000-8000-000000000015',1,
  '{"fields":[{"field_key":"leave_type","label":"휴가 종류","type":"select","required":true,"options":["연차","반차(오전)","반차(오후)","병가","경조휴가","공가"]},{"field_key":"start_date","label":"휴가 시작일","type":"date","required":true},{"field_key":"end_date","label":"휴가 종료일","type":"date","required":true},{"field_key":"total_days","label":"사용 일수","type":"text","required":true},{"field_key":"emergency_contact","label":"비상 연락처","type":"text","required":false}]}',
  '[{"step_order":1,"step_kind":"approval","line_mode":"sequential","target_type":"management","required_count":1,"is_blocking":true}]',
  '{"allow_self_approval":true,"line_editable":true}','published',strftime('%Y-%m-%dT%H:%M:%fZ','now'));

UPDATE approval_templates SET current_version_id='a0000000-0000-4000-8000-000000000021' WHERE id='a0000000-0000-4000-8000-000000000011' AND current_version_id IS NULL;
UPDATE approval_templates SET current_version_id='a0000000-0000-4000-8000-000000000022' WHERE id='a0000000-0000-4000-8000-000000000012' AND current_version_id IS NULL;
UPDATE approval_templates SET current_version_id='a0000000-0000-4000-8000-000000000023' WHERE id='a0000000-0000-4000-8000-000000000013' AND current_version_id IS NULL;
UPDATE approval_templates SET current_version_id='a0000000-0000-4000-8000-000000000024' WHERE id='a0000000-0000-4000-8000-000000000014' AND current_version_id IS NULL;
UPDATE approval_templates SET current_version_id='a0000000-0000-4000-8000-000000000025' WHERE id='a0000000-0000-4000-8000-000000000015' AND current_version_id IS NULL;
