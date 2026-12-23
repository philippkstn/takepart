/**
 * Datenbank-Migrationen (MariaDB 10.11, wie auf dem Uberspace).
 *
 * Als TypeScript-Modul statt als .sql-Dateien, damit sie im gebündelten
 * migrate.mjs enthalten sind. Einträge nie ändern oder umsortieren – nur neue
 * anhängen. Ausgeführt von deploy.sh vor dem Umschalten (`node migrate.mjs`).
 */
import type { Pool, RowDataPacket } from 'mysql2/promise';
import { exec, one, type Conn } from './db.ts';
import { insertDemoBrands } from './demo.ts';

export interface Migration {
  name: string;
  statements?: string[];
  /** Für Daten-Migrationen, die mehr als SQL-Anweisungen brauchen */
  run?: (conn: Conn) => Promise<void>;
}

export const migrations: Migration[] = [
  {
    name: '001_init',
    statements: [
      `CREATE TABLE credentials (
        id VARCHAR(255) NOT NULL PRIMARY KEY,
        public_key VARBINARY(1024) NOT NULL,
        counter BIGINT UNSIGNED NOT NULL DEFAULT 0,
        transports VARCHAR(255) NULL,
        label VARCHAR(100) NOT NULL,
        created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        last_used_at DATETIME(3) NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

      `CREATE TABLE host_sessions (
        token_hash CHAR(64) NOT NULL PRIMARY KEY,
        created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        expires_at DATETIME(3) NOT NULL,
        INDEX idx_host_sessions_expires (expires_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

      `CREATE TABLE presentations (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        title VARCHAR(200) NOT NULL,
        created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

      `CREATE TABLE slides (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        presentation_id INT UNSIGNED NOT NULL,
        position INT NOT NULL,
        type VARCHAR(20) NOT NULL,
        config JSON NOT NULL,
        created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
        INDEX idx_slides_presentation (presentation_id, position),
        CONSTRAINT fk_slides_presentation FOREIGN KEY (presentation_id) REFERENCES presentations (id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

      `CREATE TABLE runs (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        presentation_id INT UNSIGNED NOT NULL,
        code CHAR(6) NULL,
        display_token CHAR(32) NOT NULL,
        state JSON NOT NULL,
        started_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        ended_at DATETIME(3) NULL,
        UNIQUE KEY uq_runs_code (code),
        UNIQUE KEY uq_runs_display_token (display_token),
        INDEX idx_runs_presentation (presentation_id),
        CONSTRAINT fk_runs_presentation FOREIGN KEY (presentation_id) REFERENCES presentations (id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

      `CREATE TABLE participants (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        run_id INT UNSIGNED NOT NULL,
        token CHAR(32) NOT NULL,
        name VARCHAR(60) NULL,
        created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        UNIQUE KEY uq_participants_token (token),
        INDEX idx_participants_run (run_id),
        CONSTRAINT fk_participants_run FOREIGN KEY (run_id) REFERENCES runs (id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

      // Eine Antwort pro Person, Folie und Runde (Runde nur beim Satz-Spiel > 1)
      `CREATE TABLE responses (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        run_id INT UNSIGNED NOT NULL,
        slide_id INT UNSIGNED NOT NULL,
        participant_id INT UNSIGNED NOT NULL,
        round INT NOT NULL DEFAULT 1,
        payload JSON NOT NULL,
        created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
        UNIQUE KEY uq_responses_once (run_id, slide_id, participant_id, round),
        INDEX idx_responses_slide (run_id, slide_id, round),
        CONSTRAINT fk_responses_run FOREIGN KEY (run_id) REFERENCES runs (id) ON DELETE CASCADE,
        CONSTRAINT fk_responses_slide FOREIGN KEY (slide_id) REFERENCES slides (id) ON DELETE CASCADE,
        CONSTRAINT fk_responses_participant FOREIGN KEY (participant_id) REFERENCES participants (id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

      // Beiträge als Karten: offene Antworten, Brainstorming, Pinnwand, Q&A
      `CREATE TABLE posts (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        run_id INT UNSIGNED NOT NULL,
        slide_id INT UNSIGNED NOT NULL,
        participant_id INT UNSIGNED NOT NULL,
        author_name VARCHAR(60) NULL,
        text VARCHAR(500) NOT NULL,
        column_index TINYINT UNSIGNED NULL,
        status ENUM('pending', 'visible', 'hidden', 'answered') NOT NULL DEFAULT 'visible',
        votes INT UNSIGNED NOT NULL DEFAULT 0,
        created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        INDEX idx_posts_slide (run_id, slide_id),
        CONSTRAINT fk_posts_run FOREIGN KEY (run_id) REFERENCES runs (id) ON DELETE CASCADE,
        CONSTRAINT fk_posts_slide FOREIGN KEY (slide_id) REFERENCES slides (id) ON DELETE CASCADE,
        CONSTRAINT fk_posts_participant FOREIGN KEY (participant_id) REFERENCES participants (id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

      `CREATE TABLE post_votes (
        post_id INT UNSIGNED NOT NULL,
        participant_id INT UNSIGNED NOT NULL,
        PRIMARY KEY (post_id, participant_id),
        CONSTRAINT fk_post_votes_post FOREIGN KEY (post_id) REFERENCES posts (id) ON DELETE CASCADE,
        CONSTRAINT fk_post_votes_participant FOREIGN KEY (participant_id) REFERENCES participants (id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    ],
  },
  {
    name: '002_brands',
    statements: [
      // Optionales Branding pro Präsentation: Name, Farben, Logo (als Datei in der DB)
      `CREATE TABLE brands (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        name VARCHAR(100) NOT NULL,
        accent CHAR(7) NOT NULL,
        chart CHAR(7) NOT NULL,
        logo MEDIUMBLOB NULL,
        logo_type VARCHAR(40) NULL,
        created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
      `ALTER TABLE presentations
        ADD COLUMN brand_id INT UNSIGNED NULL AFTER title,
        ADD CONSTRAINT fk_presentations_brand FOREIGN KEY (brand_id) REFERENCES brands (id) ON DELETE SET NULL`,
    ],
  },
  {
    // Demo-Brandings für den ersten Start (fiktive Namen, verschiedene Farbschemata)
    name: '003_demo_brands',
    run: insertDemoBrands,
  },
  {
    // Slides-Engine: importierte Folienbilder, Sprechernotizen, Präsentations-Einstellungen, Freigabe-Link
    name: '004_slides_engine',
    statements: [
      `CREATE TABLE assets (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        presentation_id INT UNSIGNED NOT NULL,
        public_id CHAR(32) NOT NULL,
        mime VARCHAR(40) NOT NULL,
        width INT UNSIGNED NOT NULL,
        height INT UNSIGNED NOT NULL,
        data MEDIUMBLOB NOT NULL,
        thumb MEDIUMBLOB NULL,
        thumb_mime VARCHAR(40) NULL,
        created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        UNIQUE KEY uq_assets_public_id (public_id),
        INDEX idx_assets_presentation (presentation_id),
        CONSTRAINT fk_assets_presentation FOREIGN KEY (presentation_id) REFERENCES presentations (id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
      `ALTER TABLE slides ADD COLUMN notes TEXT NULL AFTER config`,
      `ALTER TABLE presentations
        ADD COLUMN share_slides TINYINT(1) NOT NULL DEFAULT 1 AFTER brand_id,
        ADD COLUMN target_minutes SMALLINT UNSIGNED NULL AFTER share_slides`,
      `ALTER TABLE runs ADD COLUMN handout_token CHAR(32) NULL AFTER display_token, ADD UNIQUE KEY uq_runs_handout_token (handout_token)`,
    ],
  },
  {
    // Kartenwand: Gruppen (Cluster) je Wand, Platzierungen und Tabellenzeilen je Folie.
    // Karten sind Beiträge (posts); von der Moderation ergänzte Karten haben keine Person.
    name: '005_board',
    statements: [
      `CREATE TABLE board_groups (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        run_id INT UNSIGNED NOT NULL,
        board VARCHAR(60) NOT NULL,
        name VARCHAR(120) NOT NULL,
        position INT NOT NULL DEFAULT 0,
        participant_id INT UNSIGNED NULL,
        created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        INDEX idx_board_groups_run (run_id, board),
        CONSTRAINT fk_board_groups_run FOREIGN KEY (run_id) REFERENCES runs (id) ON DELETE CASCADE,
        CONSTRAINT fk_board_groups_participant FOREIGN KEY (participant_id) REFERENCES participants (id) ON DELETE SET NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
      `ALTER TABLE posts
        MODIFY participant_id INT UNSIGNED NULL,
        ADD COLUMN group_id INT UNSIGNED NULL AFTER column_index,
        ADD CONSTRAINT fk_posts_group FOREIGN KEY (group_id) REFERENCES board_groups (id) ON DELETE SET NULL`,
      // target: 'c<postId>' oder 'g<groupId>'; lane/cell beim Zuordnen, position/fields in der Ergebnistabelle
      `CREATE TABLE board_places (
        run_id INT UNSIGNED NOT NULL,
        slide_id INT UNSIGNED NOT NULL,
        target VARCHAR(12) NOT NULL,
        lane TINYINT UNSIGNED NULL,
        cell TINYINT UNSIGNED NULL,
        position INT NOT NULL DEFAULT 0,
        fields TEXT NULL,
        PRIMARY KEY (run_id, slide_id, target),
        CONSTRAINT fk_board_places_run FOREIGN KEY (run_id) REFERENCES runs (id) ON DELETE CASCADE,
        CONSTRAINT fk_board_places_slide FOREIGN KEY (slide_id) REFERENCES slides (id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    ],
  },
  {
    // Mehrere Konten: jedes mit eigenen Passkeys, optionalem Passwort, eigenen Präsentationen und Brandings.
    // Bestehende Daten gehören danach dem Konto „admin“; alle Sitzungen enden (neu anmelden).
    name: '006_accounts',
    run: async (conn) => {
      await exec(
        conn,
        `CREATE TABLE users (
          id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
          username VARCHAR(100) NOT NULL,
          password_hash VARCHAR(255) NULL,
          webauthn_handle VARCHAR(64) NOT NULL,
          is_admin TINYINT(1) NOT NULL DEFAULT 0,
          created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
          last_login_at DATETIME(3) NULL,
          UNIQUE KEY uq_users_username (username)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
      );
      for (const table of ['credentials', 'presentations', 'brands']) {
        await exec(conn, `ALTER TABLE ${table} ADD COLUMN user_id INT UNSIGNED NULL`);
      }
      const used = await one<{ n: number }>(conn, 'SELECT (SELECT COUNT(*) FROM credentials) + (SELECT COUNT(*) FROM presentations) AS n');
      if (Number(used?.n) > 0) {
        // Bisherige Passkeys wurden mit der Kennung „slides-host“ angelegt – beibehalten.
        await exec(conn, "INSERT INTO users (id, username, webauthn_handle, is_admin) VALUES (1, 'admin', ?, 1)", [
          Buffer.from('slides-host').toString('base64url'),
        ]);
        for (const table of ['credentials', 'presentations', 'brands']) await exec(conn, `UPDATE ${table} SET user_id = 1`);
      } else {
        // Frische Installation: die Demo-Brandings bekommt jedes neue Konto selbst.
        await exec(conn, 'DELETE FROM brands');
      }
      for (const table of ['credentials', 'presentations', 'brands']) {
        await exec(
          conn,
          `ALTER TABLE ${table} MODIFY user_id INT UNSIGNED NOT NULL,
            ADD CONSTRAINT fk_${table}_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE`,
        );
      }
      await exec(conn, 'DELETE FROM host_sessions');
      await exec(
        conn,
        `ALTER TABLE host_sessions ADD COLUMN user_id INT UNSIGNED NOT NULL AFTER token_hash,
          ADD CONSTRAINT fk_host_sessions_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE`,
      );
    },
  },
  {
    // Zeitstempel mit CURRENT_TIMESTAMP-Vorgabe wurden in der Zeitzone des Datenbankservers
    // gespeichert, aber als UTC gelesen. Seit jede Verbindung UTC nutzt, einmalig umrechnen.
    // Auf Servern mit UTC (z. B. Docker) ist der Versatz 0 und es passiert nichts.
    name: '007_utc_timestamps',
    run: async (db) => {
      const conn = await (db as Pool).getConnection();
      let offset = 0;
      try {
        await conn.query('SET time_zone = @@global.time_zone');
        const [rows] = await conn.query<RowDataPacket[]>('SELECT TIMESTAMPDIFF(MINUTE, UTC_TIMESTAMP(), NOW()) AS off');
        offset = Number(rows[0]?.off ?? 0);
      } finally {
        await conn.query("SET time_zone = '+00:00'");
        conn.release();
      }
      if (offset === 0) return;
      const columns: Record<string, string[]> = {
        credentials: ['created_at'],
        host_sessions: ['created_at'],
        users: ['created_at'],
        presentations: ['created_at', 'updated_at'],
        slides: ['created_at', 'updated_at'],
        brands: ['created_at', 'updated_at'],
        assets: ['created_at'],
        runs: ['started_at'],
        participants: ['created_at'],
        responses: ['created_at', 'updated_at'],
        posts: ['created_at'],
        board_groups: ['created_at'],
      };
      for (const [table, cols] of Object.entries(columns)) {
        // updated_at ausdrücklich mit setzen, sonst stempelt ON UPDATE die Zeile neu
        await exec(
          db,
          `UPDATE ${table} SET ${cols.map((c) => `${c} = ${c} - INTERVAL ? MINUTE`).join(', ')}`,
          cols.map(() => offset),
        );
      }
    },
  },
  {
    // Breakout: Arbeitsgruppe (Index der Einteilung aus „Gruppen bilden“), in der eine Karte
    // gesammelt wurde. Fest beim Anlegen gespeichert – spätere Umbesetzungen ändern die Herkunft nicht.
    name: '008_breakout',
    statements: ['ALTER TABLE posts ADD COLUMN team SMALLINT UNSIGNED NULL AFTER group_id'],
  },
  {
    // Probeläufe (nicht im Archiv), simulierte Teilnehmende und eigene Übungsbausteine je Konto
    name: '009_prep',
    statements: [
      'ALTER TABLE runs ADD COLUMN rehearsal TINYINT(1) NOT NULL DEFAULT 0',
      'ALTER TABLE participants ADD COLUMN fake TINYINT(1) NOT NULL DEFAULT 0',
      `CREATE TABLE blocks (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        user_id INT UNSIGNED NOT NULL,
        name VARCHAR(100) NOT NULL,
        slides MEDIUMTEXT NOT NULL,
        created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        INDEX idx_blocks_user (user_id),
        CONSTRAINT fk_blocks_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    ],
  },
  {
    // Ablaufplan: Soll-Dauer, Phasenfolge für den Countdown (JSON) und Auto-Start je Folie
    name: '010_schedule',
    statements: [
      `ALTER TABLE slides
         ADD COLUMN planned_minutes SMALLINT UNSIGNED NULL,
         ADD COLUMN phases TEXT NULL,
         ADD COLUMN auto_countdown TINYINT(1) NOT NULL DEFAULT 0`,
    ],
  },
  {
    // Nach dem Workshop: Protokollnotizen der Moderation je Folie und ein eigener Link
    // zum Teilen des Fotoprotokolls (mit oder ohne Namen).
    name: '011_after',
    statements: [
      `CREATE TABLE run_notes (
        run_id INT UNSIGNED NOT NULL,
        slide_id INT UNSIGNED NOT NULL,
        text TEXT NOT NULL,
        updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
        PRIMARY KEY (run_id, slide_id),
        CONSTRAINT fk_run_notes_run FOREIGN KEY (run_id) REFERENCES runs (id) ON DELETE CASCADE,
        CONSTRAINT fk_run_notes_slide FOREIGN KEY (slide_id) REFERENCES slides (id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
      `ALTER TABLE runs ADD COLUMN protocol_token CHAR(32) NULL AFTER handout_token,
        ADD COLUMN protocol_names TINYINT NOT NULL DEFAULT 1 AFTER protocol_token,
        ADD UNIQUE KEY uq_runs_protocol_token (protocol_token)`,
    ],
  },
  {
    // Geteiltes Fotoprotokoll wahlweise mit den Folien (Folienbilder); Standard aus
    name: '012_protocol_slides',
    statements: [`ALTER TABLE runs ADD COLUMN protocol_slides TINYINT NOT NULL DEFAULT 0 AFTER protocol_names`],
  },
  {
    // Geteiltes Fotoprotokoll läuft optional automatisch ab (UTC; NULL = nie)
    name: '013_protocol_expires',
    statements: [`ALTER TABLE runs ADD COLUMN protocol_expires DATETIME(3) NULL AFTER protocol_slides`],
  },
  {
    // Folienbilder in doppelter Auflösung (Druck, große Beamer) und Textebene der PDF-Seite (JSON)
    name: '014_asset_hires',
    statements: [
      `ALTER TABLE assets
         ADD COLUMN hires MEDIUMBLOB NULL AFTER thumb_mime,
         ADD COLUMN hires_mime VARCHAR(40) NULL AFTER hires,
         ADD COLUMN text_layer MEDIUMTEXT NULL AFTER hires_mime`,
    ],
  },
  {
    // Präsentationen mit anderen Konten teilen: ansehen, bearbeiten oder moderieren (siehe access.ts)
    name: '015_shares',
    statements: [
      `CREATE TABLE presentation_shares (
        presentation_id INT UNSIGNED NOT NULL,
        user_id INT UNSIGNED NOT NULL,
        role ENUM('view', 'edit', 'host') NOT NULL,
        created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        PRIMARY KEY (presentation_id, user_id),
        INDEX idx_presentation_shares_user (user_id),
        CONSTRAINT fk_presentation_shares_presentation FOREIGN KEY (presentation_id) REFERENCES presentations (id) ON DELETE CASCADE,
        CONSTRAINT fk_presentation_shares_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    ],
  },
  {
    // Versionen und gemeinsames Bearbeiten:
    //   slides.rev                  – zählt jede Änderung einer Folie (Konflikte beim parallelen Bearbeiten)
    //   presentations.edited_at     – letzte inhaltliche Änderung (updated_at ändert sich auch bei Verwaltungsdaten)
    //   presentation_edits          – wer seit wann bearbeitet (für „bearbeitet von“ an der nächsten Version)
    //   presentation_versions       – Schnappschuss (JSON) aller Folien samt Notizen und Ablaufplan
    //   version_assets              – Folienbilder, die eine Version braucht (bleiben beim Aufräumen erhalten)
    name: '016_versions',
    statements: [
      'ALTER TABLE slides ADD COLUMN rev INT UNSIGNED NOT NULL DEFAULT 0',
      'ALTER TABLE presentations ADD COLUMN edited_at DATETIME(3) NULL',
      `CREATE TABLE presentation_edits (
        presentation_id INT UNSIGNED NOT NULL,
        user_id INT UNSIGNED NOT NULL,
        edited_at DATETIME(3) NOT NULL,
        PRIMARY KEY (presentation_id, user_id),
        CONSTRAINT fk_presentation_edits_presentation FOREIGN KEY (presentation_id) REFERENCES presentations (id) ON DELETE CASCADE,
        CONSTRAINT fk_presentation_edits_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
      `CREATE TABLE presentation_versions (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        presentation_id INT UNSIGNED NOT NULL,
        created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        created_by INT UNSIGNED NULL,
        reason VARCHAR(20) NOT NULL,
        label VARCHAR(120) NULL,
        editors TEXT NULL,
        hash CHAR(64) NOT NULL,
        slide_count INT UNSIGNED NOT NULL,
        data MEDIUMTEXT NOT NULL,
        INDEX idx_presentation_versions (presentation_id, created_at),
        CONSTRAINT fk_presentation_versions_presentation FOREIGN KEY (presentation_id) REFERENCES presentations (id) ON DELETE CASCADE,
        CONSTRAINT fk_presentation_versions_user FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
      `CREATE TABLE version_assets (
        version_id INT UNSIGNED NOT NULL,
        public_id CHAR(32) NOT NULL,
        PRIMARY KEY (version_id, public_id),
        INDEX idx_version_assets_public (public_id),
        CONSTRAINT fk_version_assets_version FOREIGN KEY (version_id) REFERENCES presentation_versions (id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    ],
  },
  {
    // Verknüpfung mit Google Slides (Freigabelink): Quelle je Präsentation, Kennung der Google-Folie je Bildfolie
    name: '017_google_source',
    statements: [
      `CREATE TABLE presentation_sources (
        presentation_id INT UNSIGNED NOT NULL PRIMARY KEY,
        kind VARCHAR(20) NOT NULL,
        file_id VARCHAR(100) NOT NULL,
        auto_sync TINYINT(1) NOT NULL DEFAULT 1,
        synced_hash CHAR(64) NULL,
        synced_at DATETIME(3) NULL,
        remote_hash CHAR(64) NULL,
        checked_at DATETIME(3) NULL,
        error VARCHAR(300) NULL,
        CONSTRAINT fk_presentation_sources_presentation FOREIGN KEY (presentation_id) REFERENCES presentations (id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
      // source_hash: Prüfsumme des zuletzt übernommenen Seitenbilds samt Notizen – unveränderte Seiten werden nicht neu hochgeladen
      'ALTER TABLE slides ADD COLUMN source_key VARCHAR(100) NULL, ADD COLUMN source_hash CHAR(64) NULL',
    ],
  },
  {
    // Abschnitte der Folienliste: Titel an der Folie, mit der ein Abschnitt beginnt (nur Editor/Steuerpult)
    name: '018_slide_sections',
    statements: ['ALTER TABLE slides ADD COLUMN section VARCHAR(80) NULL'],
  },
  {
    // Rolle „Bearbeiten & Moderieren“: Bearbeiten und Moderieren sind sonst getrennt (siehe access.ts)
    name: '019_share_role_edit_host',
    statements: ["ALTER TABLE presentation_shares MODIFY role ENUM('view', 'edit', 'host', 'edit_host') NOT NULL"],
  },
  {
    // PowerPoint-Add-in: Kopplung per Code (kurzlebig, einmalig), danach Token für den Abgleich
    // einer Präsentation. Code und Token nur gehasht; Zeile weg = Verbindung getrennt.
    name: '020_addin_links',
    statements: [
      `CREATE TABLE addin_links (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        user_id INT UNSIGNED NOT NULL,
        presentation_id INT UNSIGNED NOT NULL,
        code_hash CHAR(64) NULL,
        code_expires DATETIME(3) NULL,
        token_hash CHAR(64) NULL,
        device VARCHAR(100) NULL,
        created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        connected_at DATETIME(3) NULL,
        last_used_at DATETIME(3) NULL,
        UNIQUE KEY uq_addin_links_code (code_hash),
        UNIQUE KEY uq_addin_links_token (token_hash),
        INDEX idx_addin_links_presentation (presentation_id, user_id),
        CONSTRAINT fk_addin_links_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
        CONSTRAINT fk_addin_links_presentation FOREIGN KEY (presentation_id) REFERENCES presentations (id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    ],
  },
  {
    // Ausgeblendete Folien (wie „Folie ausblenden“ in PowerPoint/Google): beim Blättern übersprungen,
    // bleiben aber in der Liste und lassen sich gezielt aufrufen. Übernimmt der Abgleich aus der Quelle.
    name: '021_slide_skipped',
    statements: ['ALTER TABLE slides ADD COLUMN skipped TINYINT(1) NOT NULL DEFAULT 0'],
  },
  {
    // Dateien zum Herunterladen (Folientyp „download“). Die zufällige public_id ist das Zugriffsrecht
    // (wie bei Folienbildern); Folien verweisen über `config.files[].id` darauf.
    name: '022_files',
    statements: [
      `CREATE TABLE files (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        presentation_id INT UNSIGNED NOT NULL,
        public_id CHAR(32) NOT NULL,
        name VARCHAR(200) NOT NULL,
        size INT UNSIGNED NOT NULL,
        data LONGBLOB NOT NULL,
        created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        UNIQUE KEY uq_files_public_id (public_id),
        INDEX idx_files_presentation (presentation_id),
        CONSTRAINT fk_files_presentation FOREIGN KEY (presentation_id) REFERENCES presentations (id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    ],
  },
  {
    // Wer welche Unterlagen geöffnet hat (Datei-Folie): je Person und Eintrag höchstens einmal.
    // item = 'f:<public_id>' (Datei) oder 'l:<Prüfsumme der Adresse>' (Link) – siehe downloadItemKey.
    name: '023_downloads',
    statements: [
      `CREATE TABLE downloads (
        run_id INT UNSIGNED NOT NULL,
        participant_id INT UNSIGNED NOT NULL,
        slide_id INT UNSIGNED NOT NULL,
        item VARCHAR(40) NOT NULL,
        created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        PRIMARY KEY (run_id, participant_id, slide_id, item),
        CONSTRAINT fk_downloads_run FOREIGN KEY (run_id) REFERENCES runs (id) ON DELETE CASCADE,
        CONSTRAINT fk_downloads_participant FOREIGN KEY (participant_id) REFERENCES participants (id) ON DELETE CASCADE,
        CONSTRAINT fk_downloads_slide FOREIGN KEY (slide_id) REFERENCES slides (id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    ],
  },
  {
    // Papierkorb: Löschen setzt deleted_at, endgültig gelöscht wird nach TRASH_DAYS (oder von Hand).
    // Archiv: je Konto (geteilte Präsentationen verschwinden nicht für alle), reine Ordnung der Liste.
    name: '024_trash_archive',
    statements: [
      'ALTER TABLE presentations ADD COLUMN deleted_at DATETIME(3) NULL, ADD INDEX idx_presentations_deleted (deleted_at)',
      `CREATE TABLE presentation_archive (
        user_id INT UNSIGNED NOT NULL,
        presentation_id INT UNSIGNED NOT NULL,
        archived_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        PRIMARY KEY (user_id, presentation_id),
        CONSTRAINT fk_presentation_archive_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
        CONSTRAINT fk_presentation_archive_presentation FOREIGN KEY (presentation_id) REFERENCES presentations (id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    ],
  },
  {
    // QR-Code bei Verbindungsabbrüchen je Präsentation einstellbar (JSON, NULL = Standard);
    // geteiltes Fotoprotokoll mit den freigegebenen Dateien (wie protocol_slides, Standard aus)
    name: '025_rejoin_hint_protocol_files',
    statements: [
      'ALTER TABLE presentations ADD COLUMN rejoin_hint TEXT NULL',
      'ALTER TABLE runs ADD COLUMN protocol_files TINYINT(1) NOT NULL DEFAULT 0',
    ],
  },
  {
    // Anonymer Beamer: keine Teilnehmerzahl, keine Namen (Platzhalter „Person n“)
    name: '026_presentation_anonymous',
    statements: ['ALTER TABLE presentations ADD COLUMN anonymous TINYINT(1) NOT NULL DEFAULT 0'],
  },
  {
    // Übernehmen per Name nur aus demselben Netz: HMAC des Netzes (IPv4 ganz, IPv6 /64), nie die Adresse;
    // von der Moderation angelegte Personen (ohne Gerät) markiert, damit sie übernehmbar bleiben
    name: '027_participant_network',
    statements: ['ALTER TABLE participants ADD COLUMN net_hash VARBINARY(32) NULL, ADD COLUMN host_added TINYINT(1) NOT NULL DEFAULT 0'],
  },
  {
    // Erste Verbindung eines Eintrags: Nur Einträge mit Namen oder Verbindung zählen gegen die
    // Obergrenze je Durchführung – per Skript angelegte, nie verbundene blockieren niemanden.
    // Bestehende Einträge offener Durchführungen gelten als verbunden (Einspielen mitten im Vortrag).
    name: '028_participant_connected',
    statements: [
      'ALTER TABLE participants ADD COLUMN connected_at DATETIME(3) NULL',
      'UPDATE participants SET connected_at = created_at WHERE run_id IN (SELECT id FROM runs WHERE ended_at IS NULL)',
    ],
  },
  {
    // Sammel-Link fürs Fotoprotokoll: ein Link für mehrere beendete Durchführungen (auch aus
    // verschiedenen Präsentationen) mit Startseite zur Auswahl. Gehört dem Konto, das ihn anlegt;
    // die Durchführungen stehen einzeln darin (spätere kommen nie von selbst dazu). `position` ist
    // die Nummer im Link – nie die interne ID; `last_position` = zuletzt vergebene, damit eine
    // entfernte Nummer nie an eine andere Durchführung geht.
    name: '029_protocol_collections',
    statements: [
      `CREATE TABLE protocol_collections (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        user_id INT UNSIGNED NOT NULL,
        token VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
        title VARCHAR(200) NOT NULL,
        names TINYINT(1) NOT NULL DEFAULT 1,
        slides TINYINT(1) NOT NULL DEFAULT 0,
        files TINYINT(1) NOT NULL DEFAULT 0,
        expires_at DATETIME(3) NULL,
        last_position INT UNSIGNED NOT NULL DEFAULT 0,
        created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        UNIQUE KEY uq_protocol_collections_token (token),
        INDEX idx_protocol_collections_user (user_id),
        CONSTRAINT fk_protocol_collections_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
      `CREATE TABLE protocol_collection_runs (
        collection_id INT UNSIGNED NOT NULL,
        run_id INT UNSIGNED NOT NULL,
        position INT UNSIGNED NOT NULL,
        PRIMARY KEY (collection_id, position),
        UNIQUE KEY uq_protocol_collection_runs_run (collection_id, run_id),
        INDEX idx_protocol_collection_runs_run (run_id),
        CONSTRAINT fk_protocol_collection_runs_collection FOREIGN KEY (collection_id) REFERENCES protocol_collections (id) ON DELETE CASCADE,
        CONSTRAINT fk_protocol_collection_runs_run FOREIGN KEY (run_id) REFERENCES runs (id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    ],
  },
];
