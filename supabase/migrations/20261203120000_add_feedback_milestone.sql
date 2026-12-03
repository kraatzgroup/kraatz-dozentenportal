-- Add milestone + user_id to feedback_responses so that each Elite-Kleingruppe
-- feedback can be tied to the 25%/50%/75% milestone and to the submitting user.
ALTER TABLE feedback_responses
  ADD COLUMN IF NOT EXISTS milestone INTEGER,
  ADD COLUMN IF NOT EXISTS user_id UUID;

-- Restrict milestone to the three supported values (legacy rows stay NULL).
ALTER TABLE feedback_responses
  ADD CONSTRAINT feedback_responses_milestone_check
  CHECK (milestone IS NULL OR milestone IN (25, 50, 75));

-- One submission per user per milestone. Existing legacy rows (NULL user_id /
-- NULL milestone) are unaffected by the partial index.
CREATE UNIQUE INDEX IF NOT EXISTS idx_feedback_user_milestone_unique
  ON feedback_responses (user_id, milestone)
  WHERE user_id IS NOT NULL AND milestone IS NOT NULL;

-- Allow authenticated users to read their own submissions so the dashboard can
-- show which milestones have already been completed.
CREATE POLICY "Users can view their own feedback" ON feedback_responses
  FOR SELECT
  TO authenticated
  USING (user_id = auth.uid());