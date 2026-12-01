-- Allow Pre-Production Scene Kit and Brand Avatar approval cards in AI Creative Marketing.
ALTER TABLE marketing_approvals
  DROP CONSTRAINT IF EXISTS marketing_approvals_action_type_check;

ALTER TABLE marketing_approvals
  ADD CONSTRAINT marketing_approvals_action_type_check
  CHECK (action_type IN (
    'generate_scene_kit',
    'generate_brand_avatar',
    'generate_keyframe',
    'generate_voiceover',
    'generate_music',
    'generate_video',
    'launch_meta_campaign',
    'update_brand'
  ));
