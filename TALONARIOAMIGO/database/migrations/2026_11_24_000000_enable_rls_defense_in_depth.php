<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;

/**
 * P1-1 (SELL_READY_CHECKLIST.md): defensa en profundidad para cuando la base de datos
 * corre sobre Supabase Postgres (producción desde el 21/11/2026, ver docs/SUPABASE_SETUP.md)
 * y alguien expone el Data API (PostgREST) de ese proyecto. La app ya usa su propio rol
 * (`talonario_app`, sin privilegios para `anon`/`authenticated`) y ya se activó RLS a mano
 * una vez vía SQL Editor; esta migración deja esa misma protección en código, para que se
 * aplique sola en cualquier base nueva (staging, recuperación de desastre) sin depender de
 * recordar el paso manual, y para que cubra tablas nuevas (ej. whatsapp_conversaciones)
 * automáticamente, ya que recorre todas las tablas de `public` en el momento de migrar.
 *
 * Es un no-op seguro en cualquier otro entorno: Render Postgres y SQLite (desarrollo/tests)
 * no tienen los roles `anon`/`authenticated`, así que la migración detecta su ausencia y no
 * hace nada. La conexión propia de Laravel (dueña de las tablas) nunca se ve afectada por RLS
 * salvo que se use FORCE ROW LEVEL SECURITY, que no se activa aquí.
 */
return new class extends Migration
{
    private function supabaseRolesPresent(): bool
    {
        if (DB::connection()->getDriverName() !== 'pgsql') {
            return false;
        }

        $found = DB::select("select 1 from pg_roles where rolname in ('anon', 'authenticated')");

        return count($found) > 0;
    }

    private function publicTables(): array
    {
        return array_column(
            DB::select("select tablename from pg_tables where schemaname = 'public'"),
            'tablename'
        );
    }

    public function up(): void
    {
        if (! $this->supabaseRolesPresent()) {
            return;
        }

        foreach ($this->publicTables() as $table) {
            DB::statement("alter table \"{$table}\" enable row level security");
            DB::statement("drop policy if exists talonario_deny_postgrest on \"{$table}\"");
            DB::statement("create policy talonario_deny_postgrest on \"{$table}\" for all to anon, authenticated using (false)");
        }
    }

    public function down(): void
    {
        if (! $this->supabaseRolesPresent()) {
            return;
        }

        foreach ($this->publicTables() as $table) {
            DB::statement("drop policy if exists talonario_deny_postgrest on \"{$table}\"");
            DB::statement("alter table \"{$table}\" disable row level security");
        }
    }
};
