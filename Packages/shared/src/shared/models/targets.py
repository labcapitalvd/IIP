from shared.db import TableInfo


class CoreTargetTable:
    # --- Reference & Security Schemas ---
    LOG_ACTION_TYPES = TableInfo("log_action_types", "reference")
    FILE_TYPES = TableInfo("file_types", "reference")
    USER_TIERS = TableInfo("user_tiers", "reference")
    RESOURCE_ROLES = TableInfo(
        "resource_roles", "reference"
    )  # Renamed from ACCESS_LEVELS
    SYSTEM_ROLES = TableInfo("system_roles", "reference")
    PERMISSIONS = TableInfo("permissions", "reference")
    COMMENT_TYPES = TableInfo("comment_types", "reference")
    NOTIFICATION_TYPES = TableInfo("notification_types", "reference")

    # --- Auth Schema ---
    USERS = TableInfo("users", "auth")
    REFRESH_SESSIONS = TableInfo("refresh_sessions", "auth")
    USER_DETAILS = TableInfo("user_details", "auth")
    USER_PROFILES = TableInfo("user_profiles", "auth")

    # --- Audit & Files Schema ---
    LOGS = TableInfo("logs", "audit")
    FILES = TableInfo("files", "files")
    ATTACHMENTS = TableInfo("attachments", "files")

    # --- Links Schema (Core Authorization & Membership) ---
    LINK_SYSTEM_ROLE_PERMISSION = TableInfo("system_role_permission_links", "links")
    LINK_RESOURCE_ROLE_PERMISSION = TableInfo(
        "resource_role_permission_links", "links"
    )  # Renamed from LINK_ACCESS_LEVEL_PERMISSION
    LINK_USER_SYSTEM_ROLE = TableInfo("user_system_role_links", "links")

    # --- Interactions Schema ---
    COMMENTS = TableInfo("comments", "interactions")
    NOTIFICATIONS = TableInfo("notifications", "interactions")


class TargetTable(CoreTargetTable):
    # --- Actors Schema ---
    ACTOR_SEGMENTS = TableInfo("actor_segments", "actors")
    ACTORS = TableInfo("actors", "actors")
    LINK_USER_ACTOR = TableInfo("user_actor_links", "links")
    USER_FORM_ASSIGNMENTS = TableInfo("user_form_assignments", "links")
    ASSIGNMENT_INDICATOR_RESPONSIBILITIES = TableInfo("assignment_indicator_responsibilities", "links")

    # --- Reference Schema (Extended) ---
    FIELD_TYPES = TableInfo("field_types", "reference")
    RELATIONAL_OPERATORS = TableInfo("relational_operators", "reference")
    RULE_TYPES = TableInfo("rule_types", "reference")
    SUBMISSION_STATUS_TYPES = TableInfo("submission_status_types", "reference")

    # --- Forms Schema ---
    FORMS = TableInfo("forms", "forms")
    SECTION_TYPES = TableInfo("section_types", "forms")
    SECTIONS = TableInfo("sections", "forms")
    INFORMATIONS = TableInfo("information", "forms")
    QUESTIONS = TableInfo("questions", "forms")
    CARD_TEMPLATES = TableInfo("card_templates", "forms")
    FIELD_GROUPS = TableInfo("field_groups", "forms")
    FIELDS = TableInfo("fields", "forms")
    FIELD_CHOICES = TableInfo("field_choices", "forms")
    FIELD_CHOICE_TEXT_INPUTS = TableInfo("field_choice_text_inputs", "forms")

    # --- Rules Schema ---
    SECTION_DEPENDENCIES = TableInfo("section_dependencies", "rules")
    FIELD_DEPENDENCIES = TableInfo("field_dependencies", "rules")
    FIELD_RULES = TableInfo("field_rules", "rules")

    # --- Submissions & Grading Schemas ---
    SUBMISSIONS = TableInfo("submissions", "submissions")
    REOPEN_REQUESTS = TableInfo("reopen_requests", "submissions")
    ASSIGNMENTS = TableInfo("assignments", "grading")
    CRITERIA = TableInfo("criteria", "grading")
    GRADES = TableInfo("grades", "grading")
    RESULTS = TableInfo("results", "grading")
    FORM_RESULTS = TableInfo("form_results", "grading")
    SECTION_RESULTS = TableInfo("section_results", "grading")
    QUESTION_RESULTS = TableInfo("question_results", "grading")

    # --- Answers & Form Links ---
    ANSWERS_CARD_ENTRY = TableInfo("answers_card_entry", "submissions")
    ANSWERS = TableInfo("answers", "submissions")
    ANSWERS_BOOLEAN = TableInfo("answers_boolean", "submissions")
    ANSWERS_DATE = TableInfo("answers_date", "submissions")
    ANSWERS_FILE = TableInfo("answers_file", "submissions")
    ANSWERS_MULTI_CHOICE = TableInfo("answers_multi_choice", "submissions")
    ANSWERS_NUMERIC = TableInfo("answers_numeric", "submissions")
    ANSWERS_SINGLE_CHOICE = TableInfo("answers_single_choice", "submissions")
    ANSWERS_TEXT = TableInfo("answers_texts", "submissions")
    ANSWERS_CHOICE_TEXTS = TableInfo("answers_choice_texts", "submissions")
    LINK_CHOICE_MULTICHOICE = TableInfo("choice_multichoice_links", "links")


class DriveTargetTable:
    """Tablas operativas de integración con Google Drive (fuera de TargetTableEnum)."""

    DRIVE_FOLDERS = TableInfo("drive_folders", "files")
    DRIVE_UPLOAD_SESSIONS = TableInfo("drive_upload_sessions", "files")
    DRIVE_ACCESS_GRANTS = TableInfo("drive_access_grants", "files")
    DRIVE_CONFIG = TableInfo("drive_config", "files")


class ExtendedFormTargetTable:
    """Tablas extendidas del esquema forms (fuera de TargetTableEnum)."""

    QUESTION_LOOP_REFERENCES = TableInfo("question_loop_references", "forms")
