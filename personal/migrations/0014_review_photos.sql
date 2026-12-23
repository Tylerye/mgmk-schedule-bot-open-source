-- Reviews may carry one attached photo. Telegram stores the file; the row keeps
-- only its file references so the image is accessible through the bot.
ALTER TABLE reviews ADD COLUMN photo TEXT;
