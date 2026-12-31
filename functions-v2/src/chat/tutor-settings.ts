import {Firestore} from "firebase-admin/firestore";

// The `learnNewSessions` switch; its semantics are under "Runtime settings" in functions-v2/README.md.
export const chatTutorSettingsPath = "settings/chatTutor";

export async function learnNewSessionsEnabled(firestore: Firestore): Promise<boolean> {
  try {
    const settings = await firestore.doc(chatTutorSettingsPath).get();
    return settings.data()?.learnNewSessions === true;
  } catch (error) {
    console.warn("chat tutor settings unreadable; new conversations use the legacy tutor", error);
    return false;
  }
}
