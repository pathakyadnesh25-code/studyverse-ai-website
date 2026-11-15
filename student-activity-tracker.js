
/* =========================================================
   STUDYVERSE AI
   STUDENT ACTIVITY TRACKING ENGINE
   Version 1.0

   FEATURES
   1. Active study-time tracking
   2. Automatic session management
   3. Inactivity detection
   4. Browser tab visibility tracking
   5. Session recovery after refresh
   6. Supabase activity storage
   7. Chapter and topic identification
========================================================= */

(() => {
    "use strict";

    const supabase = window.studyverseSupabase;

    if (!supabase) {
        console.error(
            "STUDYVERSE AI: Supabase client not initialized."
        );
        return;
    }

    const CONFIG = {
        TABLE_SESSIONS: "student_activity_sessions",
        TABLE_EVENTS: "student_activity_events",

        HEARTBEAT_MS: 15000,
        SAVE_INTERVAL_MS: 30000,

        IDLE_TIMEOUT_MS: 60000,

        STORAGE_KEY: "studyverse_activity_session"
    };

    let state = {
        userId: null,
        sessionId: null,

        activityType: null,
        entityType: null,
        entityId: null,

        activeSeconds: 0,

        lastTick: Date.now(),
        lastInteraction: Date.now(),

        running: false,
        saving: false
    };

    let heartbeatTimer = null;
    let saveTimer = null;

    /* =====================================================
       USER AUTHENTICATION
    ===================================================== */

    async function getCurrentUser() {
        const { data, error } = await supabase.auth.getUser();

        if (error) {
            throw error;
        }

        if (!data.user) {
            throw new Error("Student is not logged in.");
        }

        return data.user;
    }

    /* =====================================================
       SESSION STORAGE
    ===================================================== */

    function saveLocalSession() {
        if (!state.sessionId) return;

        const session = {
            sessionId: state.sessionId,
            userId: state.userId,
            activityType: state.activityType,
            entityType: state.entityType,
            entityId: state.entityId
        };

        sessionStorage.setItem(
            CONFIG.STORAGE_KEY,
            JSON.stringify(session)
        );
    }

    function getLocalSession() {
        try {
            const saved = sessionStorage.getItem(
                CONFIG.STORAGE_KEY
            );

            return saved ? JSON.parse(saved) : null;

        } catch (error) {
            console.error("Session recovery error:", error);
            return null;
        }
    }

    /* =====================================================
       CREATE OR RECOVER SESSION
    ===================================================== */

    async function start(options = {}) {

        if (state.running) {
            await stop();
        }

        try {
            const user = await getCurrentUser();

            const activityType =
                options.activityType || "chapter_learning";

            const entityType = options.entityType || null;
            const entityId = options.entityId || null;

            const saved = getLocalSession();

            let recovered = false;

            if (
                saved &&
                saved.userId === user.id &&
                saved.activityType === activityType &&
                saved.entityType === entityType &&
                saved.entityId === entityId
            ) {
                const { data, error } = await supabase
                    .from(CONFIG.TABLE_SESSIONS)
                    .select("id, active_seconds, session_status")
                    .eq("id", saved.sessionId)
                    .eq("user_id", user.id)
                    .maybeSingle();

                if (!error && data &&
                    data.session_status !== "completed") {

                    state.sessionId = data.id;

                    state.activeSeconds =
                        data.active_seconds || 0;

                    recovered = true;
                }
            }

            state.userId = user.id;
            state.activityType = activityType;
            state.entityType = entityType;
            state.entityId = entityId;

            if (!recovered) {

                const { data, error } = await supabase
                    .from(CONFIG.TABLE_SESSIONS)
                    .insert({
                        user_id: user.id,
                        activity_type: activityType,
                        entity_type: entityType,
                        entity_id: entityId,
                        session_status: "active"
                    })
                    .select("id")
                    .single();

                if (error) throw error;

                state.sessionId = data.id;
                state.activeSeconds = 0;
            }

            state.lastTick = Date.now();
            state.lastInteraction = Date.now();

            state.running = true;

            saveLocalSession();

            await supabase
                .from(CONFIG.TABLE_SESSIONS)
                .update({
                    session_status: "active",
                    ended_at: null,
                    last_activity_at: new Date().toISOString()
                })
                .eq("id", state.sessionId)
                .eq("user_id", state.userId);

            startTimers();

            console.log(
                "STUDYVERSE AI: Activity tracking started.",
                state.sessionId
            );

            return {
                success: true,
                sessionId: state.sessionId,
                recovered
            };

        } catch (error) {

            console.error(
                "Activity session start failed:",
                error
            );

            return {
                success: false,
                error: error.message
            };
        }
    }

    /* =====================================================
       STUDENT INTERACTION DETECTION
    ===================================================== */

    function registerInteraction() {
        state.lastInteraction = Date.now();
    }

    function isStudentActive() {

        const recentlyActive =
            Date.now() - state.lastInteraction
            <= CONFIG.IDLE_TIMEOUT_MS;

        return (
            document.visibilityState === "visible" &&
            recentlyActive
        );
    }

    const interactionEvents = [
        "pointerdown",
        "pointermove",
        "keydown",
        "scroll",
        "touchstart"
    ];

    interactionEvents.forEach(eventName => {
        document.addEventListener(
            eventName,
            registerInteraction,
            { passive: true }
        );
    });

    /* =====================================================
       ACTIVE TIME CALCULATION
    ===================================================== */

    function calculateActiveTime() {

        const now = Date.now();

        const elapsed = Math.min(
            (now - state.lastTick) / 1000,
            CONFIG.HEARTBEAT_MS / 1000
        );

        state.lastTick = now;

        if (
            state.running &&
            isStudentActive()
        ) {
            state.activeSeconds += elapsed;
        }
    }

    /* =====================================================
       SAVE ACTIVITY TO SUPABASE
    ===================================================== */

    async function saveProgress() {

        if (
            !state.running ||
            !state.sessionId ||
            state.saving
        ) {
            return;
        }

        state.saving = true;

        try {

            const { error } = await supabase
                .from(CONFIG.TABLE_SESSIONS)
                .update({
                    active_seconds: Math.floor(
                        state.activeSeconds
                    ),

                    last_activity_at:
                        new Date().toISOString(),

                    session_status:
                        document.visibilityState === "visible"
                        ? "active"
                        : "paused"
                })
                .eq("id", state.sessionId)
                .eq("user_id", state.userId);

            if (error) throw error;

        } catch (error) {

            console.error(
                "Activity save failed:",
                error
            );

        } finally {
            state.saving = false;
        }
    }

    /* =====================================================
       TIMER MANAGEMENT
    ===================================================== */

    function startTimers() {

        clearInterval(heartbeatTimer);
        clearInterval(saveTimer);

        heartbeatTimer = setInterval(() => {

            calculateActiveTime();

        }, CONFIG.HEARTBEAT_MS);

        saveTimer = setInterval(async () => {

            calculateActiveTime();
            await saveProgress();

        }, CONFIG.SAVE_INTERVAL_MS);
    }

    /* =====================================================
       RECORD ACTIVITY EVENTS
    ===================================================== */

    async function recordEvent(options = {}) {

        if (!state.running || !state.userId) {
            console.warn(
                "Activity session is not running."
            );
            return false;
        }

        try {

            const { error } = await supabase
                .from(CONFIG.TABLE_EVENTS)
                .insert({

                    session_id: state.sessionId,
                    user_id: state.userId,

                    event_type: options.eventType,

                    entity_type:
                        options.entityType ||
                        state.entityType,

                    entity_id:
                        options.entityId ||
                        state.entityId,

                    duration_seconds:
                        options.durationSeconds || 0,

                    event_data:
                        options.eventData || {}

                });

            if (error) throw error;

            return true;

        } catch (error) {

            console.error(
                "Activity event failed:",
                error
            );

            return false;
        }
    }

    /* =====================================================
       PAUSE SESSION
    ===================================================== */

    async function pause() {

        if (!state.running) return;

        calculateActiveTime();

        await saveProgress();

        if (state.sessionId) {

            await supabase
                .from(CONFIG.TABLE_SESSIONS)
                .update({
                    session_status: "paused"
                })
                .eq("id", state.sessionId)
                .eq("user_id", state.userId);
        }
    }

    /* =====================================================
       RESUME SESSION
    ===================================================== */

    async function resume() {

        if (!state.running) return;

        state.lastTick = Date.now();
        state.lastInteraction = Date.now();

        if (state.sessionId) {

            await supabase
                .from(CONFIG.TABLE_SESSIONS)
                .update({
                    session_status: "active",
                    last_activity_at:
                        new Date().toISOString()
                })
                .eq("id", state.sessionId)
                .eq("user_id", state.userId);
        }
    }

    /* =====================================================
       STOP AND COMPLETE SESSION
    ===================================================== */

    async function stop() {

        if (!state.running) return;

        calculateActiveTime();

        await saveProgress();

        clearInterval(heartbeatTimer);
        clearInterval(saveTimer);

        const sessionId = state.sessionId;

        try {

            const { error } = await supabase
                .from(CONFIG.TABLE_SESSIONS)
                .update({
                    active_seconds: Math.floor(
                        state.activeSeconds
                    ),

                    ended_at: new Date().toISOString(),

                    session_status: "completed"
                })
                .eq("id", sessionId)
                .eq("user_id", state.userId);

            if (error) throw error;

            sessionStorage.removeItem(
                CONFIG.STORAGE_KEY
            );

            console.log(
                "STUDYVERSE AI: Session completed.",
                state.activeSeconds,
                "seconds"
            );

        } catch (error) {

            console.error(
                "Session completion failed:",
                error
            );
        }

        state.running = false;
        state.sessionId = null;
    }

    /* =====================================================
       BROWSER TAB VISIBILITY
    ===================================================== */

    document.addEventListener(
        "visibilitychange",
        async () => {

            if (!state.running) return;

            if (document.visibilityState === "hidden") {
                await pause();
            } else {
                await resume();
            }
        }
    );

    /* =====================================================
       PUBLIC API
    ===================================================== */

    window.StudyverseActivity = {

        start,
        stop,
        pause,
        resume,

        recordEvent,

        getProgress: () => ({
            sessionId: state.sessionId,
            activityType: state.activityType,
            activeSeconds: Math.floor(
                state.activeSeconds
            ),
            activeMinutes: Math.floor(
                state.activeSeconds / 60
            ),
            running: state.running
        })

    };

    console.log(
        "STUDYVERSE AI Activity Tracker v1.0 loaded."
    );

})();
