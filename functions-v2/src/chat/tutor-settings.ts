import {Firestore} from "firebase-admin/firestore";

// Read on every new conversation rather than from a param, so it flips in the Firestore console with
// no deploy. The default-deny rule keeps clients out of it. Only `true` turns Learn on: a missing
// field or document, any other value, or a failed read leaves new conversations on the legacy tutor.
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
