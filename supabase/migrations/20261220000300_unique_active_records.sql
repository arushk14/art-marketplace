/*
# One artist profile per user, one active sale per artwork

Backs up the application logic with constraints. No rows are modified.

Creation fails if duplicates already exist. To check first:

  SELECT user_id, count(*) FROM artists WHERE user_id IS NOT NULL GROUP BY 1 HAVING count(*) > 1;
  SELECT artwork_id, count(*) FROM purchases WHERE status IN ('pending', 'paid') GROUP BY 1 HAVING count(*) > 1;
*/

CREATE UNIQUE INDEX IF NOT EXISTS artists_one_per_user ON artists(user_id) WHERE user_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS purchases_one_active_per_artwork ON purchases(artwork_id) WHERE status IN ('pending', 'paid');
