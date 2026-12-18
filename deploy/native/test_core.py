"""Regression tests against a fully migrated, local Supabase-compatible PostgreSQL."""

import json
import os
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4

import psycopg
from hosted import pilot_staff
from import_skills import import_skills
from psycopg.conninfo import conninfo_to_dict
from psycopg.types.json import Jsonb


class CoreTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        url = os.environ.get("SUPABASE_TEST_DB_URL")
        if not url:
            raise unittest.SkipTest("Set SUPABASE_TEST_DB_URL to the migrated local QA database.")
        if conninfo_to_dict(url).get("host") not in {"localhost", "127.0.0.1", "::1"}:
            raise ValueError("Тестам нужна локальная база.")
        cls.db = psycopg.connect(url)
        cls.addClassCleanup(cls.db.close)

    def setUp(self):
        self.enterContext(self.db.transaction(force_rollback=True))

    def scalar(self, query, *args):
        return self.db.execute(query, args).fetchone()[0]

    def user(self, address, role=None, confirmed=True, staff=False):
        user_id = uuid4()
        meta = {"talant_app": "talant", "talant_role": role} if role else {}
        self.db.execute(
            """
            insert into auth.users(id,email,raw_user_meta_data,raw_app_meta_data,email_confirmed_at)
            values(%s,%s,%s,%s,case when %s then now() else null end)
        """,
            (user_id, address, Jsonb(meta), Jsonb({"talant_staff": True} if staff else {}), confirmed),
        )
        return user_id

    def auth(self, user_id=None):
        self.db.execute("reset role")
        self.db.execute("select set_config('request.jwt.claim.sub',%s,true)", (str(user_id or ""),))
        self.db.execute(
            "select set_config('request.jwt.claims',%s,true)",
            (json.dumps({"sub": str(user_id)} if user_id else {}),),
        )
        self.db.execute("set local role authenticated" if user_id else "set local role anon")

    def denied(self, operation, *args):
        with self.assertRaises(psycopg.Error), self.db.transaction():
            self.db.execute(operation, args)

    def test_registration_exact_domain_roles_and_confirmation(self):
        student = self.user(f"{uuid4()}@NARXOZ.KZ", "student", confirmed=False)
        company = self.user("person@business.example", "company")
        for address in (
            "student@bogusnarxoz.kz",
            "student@narxoz.kz.example",
            "a@sub.narxoz.kz",
            "a@b@narxoz.kz",
        ):
            with self.assertRaises(psycopg.errors.InvalidParameterValue), self.db.transaction():
                self.user(address, "student")
        with self.assertRaises(psycopg.errors.InvalidParameterValue), self.db.transaction():
            self.user(f"{uuid4()}@narxoz.kz", "university")
        self.auth(student)
        self.assertIsNone(self.scalar("select public.tn_role()"))
        self.denied("select * from public.tn_add_skill('unconfirmed')")
        self.db.execute("reset role")
        self.db.execute("update auth.users set email_confirmed_at=now() where id=%s", (student,))
        self.denied("update auth.users set email='changed@bad.example' where id=%s", student)
        self.auth(student)
        self.assertEqual(self.scalar("select public.tn_role()"), "student")
        self.denied("update public.tn_accounts set role='university' where id=%s", student)
        self.assertEqual(self.scalar("select count(*) from public.tn_accounts where id=%s", company), 0)
        self.auth(company)
        self.assertEqual(self.scalar("select public.tn_role()"), "company")

    def test_existing_identities_opt_in_once_and_staff_needs_a_trusted_marker(self):
        old = self.user("old@outside.example")
        staff = self.user(f"{uuid4()}@narxoz.kz", confirmed=False)
        self.db.execute(
            "update auth.users set raw_user_meta_data=%s where id=%s",
            (Jsonb({"talant_app": "talant", "talant_role": "university", "talant_staff": True}), old),
        )
        self.db.execute(
            "update auth.users set raw_app_meta_data=%s where id=%s", (Jsonb({"talant_staff": True}), staff)
        )
        self.auth(staff)
        self.assertIsNone(self.scalar("select public.tn_role()"))
        self.auth(old)
        self.assertIsNone(self.scalar("select public.tn_role()"))
        self.denied("select public.tn_join('university')")
        self.denied("select public.tn_join('student')")
        for _ in range(2):
            self.assertEqual(self.scalar("select public.tn_join('company')"), "company")
        self.db.execute("reset role")
        self.db.execute("update auth.users set email_confirmed_at=now() where id=%s", (staff,))
        self.auth(staff)
        self.assertEqual(self.scalar("select public.tn_role()"), "university")
        self.denied("select public.tn_join('company')")
        self.auth()
        self.assertIsNone(self.scalar("select public.tn_role()"))
        self.denied("select public.tn_join('company')")

    def test_operator_pilot_staff_preserves_existing_roles(self):
        email = f"{uuid4()}@example.org"
        pending = f"{uuid4()}@narxoz.kz"
        company = f"{uuid4()}@example.org"
        staff_id = self.user(email)
        self.user(pending, confirmed=False)
        company_id = self.user(company, role="company")

        def run(sql):
            return [{"ok": self.scalar(sql)}]

        for _ in range(2):
            pilot_staff(email.upper(), execute=run)
        self.assertEqual(
            self.scalar("select role from public.tn_accounts where id=%s", staff_id), "university"
        )
        for address in [pending, company, "unlisted@example.org"]:
            with self.assertRaises(ValueError):
                pilot_staff(address, execute=run)
        self.assertEqual(
            self.scalar("select role from public.tn_accounts where id=%s", company_id), "company"
        )

    def test_activate_registration_after_closed_pilot(self):
        script = Path(__file__).with_name("activate_auth.sql").read_text()
        self.db.execute("drop trigger tn_register_account on auth.users")
        old = self.user(f"{uuid4()}@narxoz.kz")
        self.db.execute(
            "create trigger narxoz_signup_guard before insert on auth.users "
            "for each row execute function public.tn_register_account()"
        )
        with self.assertRaisesRegex(psycopg.Error, "прежнего приложения"), self.db.transaction():
            self.db.execute(script)
        self.db.execute("drop trigger narxoz_signup_guard on auth.users")

        for _ in range(2):
            self.db.execute(script)
        student = self.user(f"{uuid4()}@NARXOZ.KZ", "student", confirmed=False)
        company = self.user(f"{uuid4()}@company.example", "company")
        with self.assertRaises(psycopg.errors.InvalidParameterValue), self.db.transaction():
            self.user(f"{uuid4()}@sub.narxoz.kz", "student")
        with self.assertRaises(psycopg.errors.InvalidParameterValue), self.db.transaction():
            self.user(f"{uuid4()}@narxoz.kz", "university")
        self.assertEqual(self.scalar("select count(*) from public.tn_accounts where id=%s", old), 0)
        self.auth(student)
        self.assertIsNone(self.scalar("select public.tn_role()"))
        self.auth(company)
        self.assertEqual(self.scalar("select public.tn_role()"), "company")

    def test_search_merge_preserves_every_link_and_reimport_preserves_curation(self):
        student = self.user("merge@narxoz.kz", "student")
        staff = self.user("operator@narxoz.kz", staff=True)
        seed = "Тест ESCO " + str(uuid4())
        uri = "http://data.europa.eu/esco/skill/" + str(uuid4())
        with TemporaryDirectory() as tmp:
            csv = Path(tmp, "tiny.csv")
            csv.write_text("conceptUri,preferredLabel\n" + uri + "," + seed + "\n")
            initial, _ = import_skills(self.db, csv)
            self.assertEqual(initial, 1)
            self.auth(student)
            old = self.scalar("select id from public.tn_add_skill(%s)", seed)
            new = self.scalar("select id from public.tn_add_skill(%s)", "  " + seed + "    новый ")
            self.assertEqual(
                new, self.scalar("select id from public.tn_add_skill(%s)", seed.upper() + " НОВЫЙ")
            )
            self.denied("select public.tn_merge_skills(%s,%s)", old, new)
            self.denied("select public.tn_edit_skill(%s,'rename','',array[]::text[])", new)
            self.denied("insert into public.tn_skills(name) values('Прямая запись')")
            self.db.execute("reset role")
            self.db.execute(
                "insert into public.tn_students(id,full_name,course) values(%s,'Студент',1)", (student,)
            )
            entry = self.scalar(
                "insert into public.tn_entries(student_id,kind,title,status) values(%s,'project','Проект','active') returning id",
                student,
            )
            emp = self.scalar(
                "insert into public.tn_employers(name,partner_created_by) values('Партнёр',%s) returning id",
                staff,
            )
            vacancy = self.scalar(
                """
                insert into public.tn_vacancies(employer_id,author_id,title,tasks,requirements,kind,employment,work_format,channel,destination)
                values(%s,%s,'QA','Тест','QA','job','part','remote','email','hr@example.com') returning id
            """,
                emp,
                staff,
            )
            self.db.execute(
                "insert into public.tn_student_skills(student_id,skill_id) values(%s,%s),(%s,%s)",
                (student, old, student, new),
            )
            self.db.execute(
                "insert into public.tn_entry_skills(entry_id,skill_id) values(%s,%s)", (entry, old)
            )
            self.db.execute(
                "insert into public.tn_vacancy_skills(vacancy_id,skill_id) values(%s,%s)", (vacancy, old)
            )
            self.auth(staff)
            self.db.execute(
                "select public.tn_edit_skill(%s,%s,'Русское название',array['Синоним'])",
                (new, seed + " новый"),
            )
            self.assertEqual(self.scalar("select public.tn_merge_skills(%s,%s)", old, new), new)
            self.assertEqual(self.scalar("select public.tn_resolve_skills(%s)", [old, new]), [new])
            self.auth()
            for term in (seed, "Синоним", "РУССКОЕ НАЗВАНИЕ"):
                result = self.db.execute(
                    "select id,name,exact from public.tn_search_skills(%s) where id=%s", (term, new)
                ).fetchone()
                self.assertEqual(result, (new, "Русское название", True))
            self.db.execute("reset role")
            self.assertEqual(import_skills(self.db, csv)[0], 0)
            self.assertEqual(
                self.scalar("select skill_id from public.tn_esco_concepts where uri=%s", uri), new
            )
            self.assertEqual(
                self.scalar(
                    "select count(*) from public.tn_student_skills where student_id=%s and skill_id=%s",
                    student,
                    new,
                ),
                1,
            )
            self.assertEqual(
                self.scalar("select skill_id from public.tn_entry_skills where entry_id=%s", entry), new
            )
            self.assertEqual(
                self.scalar("select skill_id from public.tn_vacancy_skills where vacancy_id=%s", vacancy), new
            )
            self.db.execute("delete from public.tn_entries where id=%s", (entry,))
            self.assertEqual(
                self.scalar("select skill_id from public.tn_student_skills where student_id=%s", student), new
            )


if __name__ == "__main__":
    unittest.main()
