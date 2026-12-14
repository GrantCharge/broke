# Backups

broke can back up its database once a day. The backup holds every row in the app's tables, the uploaded files (receipts and pictures), and the sign-in accounts. It is encrypted on the server before it leaves. Backups older than 30 days are removed.

Backups are off until you set a key and a storage place.

## Turn backups on

1. Make a key of 20 characters or more. This command makes one:

   ```bash
   openssl rand -base64 32
   ```

2. Save the key in your password manager. **Without the key, nobody can open a backup.** Do not keep the only copy on the server.
3. Pick a storage place: an S3 bucket or Google Drive.
4. Add the settings to the server's environment. In Docker Compose, list them under the broke service's `environment`.
5. Restart broke. The first backup starts after one minute.

The server also needs `SUPABASE_DB_URL`.

### S3 bucket

Cloudflare R2 and Backblaze B2 both have a free plan with 10 GB.

```
BACKUP_KEY=your-long-key
BACKUP_S3_ENDPOINT=https://<account id>.r2.cloudflarestorage.com
BACKUP_S3_BUCKET=broke-backups
BACKUP_S3_ACCESS_KEY_ID=...
BACKUP_S3_SECRET_ACCESS_KEY=...
# R2 uses auto. Backblaze B2 uses the region in its endpoint, such as us-west-004.
BACKUP_S3_REGION=auto
```

Keep the bucket private. Give the access key rights to this one bucket only.

### Google Drive

Use this when the S3 settings are empty.

1. In the Google Cloud console, make a project and turn on the Google Drive API.
2. Set up the OAuth consent screen. Set its publishing status to **In production**. In **Testing**, the refresh token stops working after 7 days.
3. Make an OAuth client of type **Web application**. Add `https://developers.google.com/oauthplayground` as a redirect URI.
4. Open the [OAuth 2.0 Playground](https://developers.google.com/oauthplayground). In its settings, tick **Use your own OAuth credentials**. Ask for the scope `https://www.googleapis.com/auth/drive.file`. Copy the refresh token.

```
BACKUP_KEY=your-long-key
GDRIVE_CLIENT_ID=...
GDRIVE_CLIENT_SECRET=...
GDRIVE_REFRESH_TOKEN=...
```

With the `drive.file` scope, broke sees only the files it made. Leave `GDRIVE_FOLDER_ID` empty with this scope.

## Check that it works

- Settings, then Database (the card Your data and backups), shows **Last good backup**. It turns red after 48 hours.
- To take a backup now, run `npm run backup`.
- To see the stored backups, run `npm run restore -- --list` with the same settings.
- A failed backup writes a line that starts with `[broke] backup` in the server log, and a row in `public.backup_runs`.

## Restore

Restore into a **new, empty** database, such as a new Supabase project. Restore refuses a database that has users. It never writes over your live data.

1. Make a new Supabase project. Copy its database URL.
2. On a computer with this repo, run `npm ci`.
3. Put the key and the storage settings in `.env`.
4. Restore the newest backup:

   ```bash
   RESTORE_DB_URL="postgresql://..." npm run restore
   ```

   To restore one backup or a local file, add `-- <name or path>` at the end.
5. The script prints the row counts. It stops with no changes if any count is wrong.
6. Point broke at the new project: change the Supabase URL, keys and `SUPABASE_DB_URL`. Then sign in and check your data.

A backup does not hold the server's environment settings. Keep those in your password manager too.

## Restore test

`scripts/restore-test.mjs` fills a scratch Postgres database, takes a backup, restores it into a second empty one, and compares every row. GitHub runs it on each pull request (`.github/workflows/restore-test.yml`).

The test uses a plain Postgres with a small stand-in for Supabase's sign-in tables. It does not prove a restore into a real Supabase project. Do one real restore into a spare project after you turn backups on, and repeat it now and then.

## Export all my data

Settings, then Database (the card Your data and backups), has **Export all my data**. It downloads a zip with one CSV file per table and your receipt files, for your account only. Bank access tokens and share links are left out. The zip is not encrypted, so keep it somewhere safe. It is not a backup you can restore.
