//! API keys live in the OS secret store (macOS Keychain, Windows Credential Manager),
//! never in project.json or localStorage.
use crate::IDENTIFIER;
use crate::error::AppResult;
use crate::legacy::LEGACY_KEYCHAIN_SERVICE;

const SERVICE: &str = IDENTIFIER;

trait SecretStore {
    fn get(&self, service: &str, provider: &str) -> Result<Option<String>, keyring::Error>;
    fn set(&self, service: &str, provider: &str, value: &str) -> Result<(), keyring::Error>;
    fn delete(&self, service: &str, provider: &str) -> Result<(), keyring::Error>;
}

struct KeyringStore;

impl SecretStore for KeyringStore {
    fn get(&self, service: &str, provider: &str) -> Result<Option<String>, keyring::Error> {
        match keyring::Entry::new(service, provider)?.get_password() {
            Ok(v) => Ok(Some(v)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(e),
        }
    }

    fn set(&self, service: &str, provider: &str, value: &str) -> Result<(), keyring::Error> {
        keyring::Entry::new(service, provider)?.set_password(value)
    }

    fn delete(&self, service: &str, provider: &str) -> Result<(), keyring::Error> {
        match keyring::Entry::new(service, provider)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(e),
        }
    }
}

fn set_secret_in(store: &impl SecretStore, provider: &str, value: &str) -> AppResult<()> {
    store.set(SERVICE, provider, value)?;
    Ok(())
}

fn get_secret_in(store: &impl SecretStore, provider: &str) -> AppResult<Option<String>> {
    if let Some(current) = store.get(SERVICE, provider)? {
        return Ok(Some(current));
    }

    if let Some(legacy) = store.get(LEGACY_KEYCHAIN_SERVICE, provider)? {
        store.set(SERVICE, provider, &legacy)?;
        return Ok(Some(legacy));
    }

    Ok(None)
}

fn delete_secret_in(store: &impl SecretStore, provider: &str) -> AppResult<()> {
    store.delete(SERVICE, provider)?;
    store.delete(LEGACY_KEYCHAIN_SERVICE, provider)?;
    Ok(())
}

#[tauri::command]
pub fn set_secret(provider: String, value: String) -> AppResult<()> {
    set_secret_in(&KeyringStore, &provider, &value)
}

#[tauri::command]
pub fn get_secret(provider: String) -> AppResult<Option<String>> {
    get_secret_in(&KeyringStore, &provider)
}

#[tauri::command]
pub fn delete_secret(provider: String) -> AppResult<()> {
    delete_secret_in(&KeyringStore, &provider)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::sync::Mutex;

    #[derive(Default)]
    struct MemorySecretStore {
        entries: Mutex<HashMap<(String, String), String>>,
    }

    impl MemorySecretStore {
        fn raw_get(&self, service: &str, provider: &str) -> Option<String> {
            self.entries
                .lock()
                .unwrap()
                .get(&(service.to_string(), provider.to_string()))
                .cloned()
        }

        fn seed(&self, service: &str, provider: &str, value: &str) {
            self.entries
                .lock()
                .unwrap()
                .insert((service.to_string(), provider.to_string()), value.to_string());
        }
    }

    impl SecretStore for MemorySecretStore {
        fn get(&self, service: &str, provider: &str) -> Result<Option<String>, keyring::Error> {
            Ok(self.raw_get(service, provider))
        }

        fn set(&self, service: &str, provider: &str, value: &str) -> Result<(), keyring::Error> {
            self.seed(service, provider, value);
            Ok(())
        }

        fn delete(&self, service: &str, provider: &str) -> Result<(), keyring::Error> {
            self.entries
                .lock()
                .unwrap()
                .remove(&(service.to_string(), provider.to_string()));
            Ok(())
        }
    }

    #[test]
    fn only_legacy_migrates_lazily_to_new_service_and_keeps_legacy() {
        let store = MemorySecretStore::default();
        store.seed(LEGACY_KEYCHAIN_SERVICE, "gemini", "legacy-key");

        let value = get_secret_in(&store, "gemini").unwrap();
        assert_eq!(value.as_deref(), Some("legacy-key"));
        assert_eq!(store.raw_get(SERVICE, "gemini").as_deref(), Some("legacy-key"));
        assert_eq!(
            store.raw_get(LEGACY_KEYCHAIN_SERVICE, "gemini").as_deref(),
            Some("legacy-key")
        );
    }

    #[test]
    fn only_new_returns_new_value() {
        let store = MemorySecretStore::default();
        set_secret_in(&store, "openai", "new-key").unwrap();

        let value = get_secret_in(&store, "openai").unwrap();
        assert_eq!(value.as_deref(), Some("new-key"));
        assert_eq!(store.raw_get(LEGACY_KEYCHAIN_SERVICE, "openai"), None);
    }

    #[test]
    fn both_exist_prefers_new_value() {
        let store = MemorySecretStore::default();
        store.seed(LEGACY_KEYCHAIN_SERVICE, "anthropic", "old-key");
        set_secret_in(&store, "anthropic", "new-key").unwrap();

        let value = get_secret_in(&store, "anthropic").unwrap();
        assert_eq!(value.as_deref(), Some("new-key"));
    }

    #[test]
    fn delete_clears_both_services_so_legacy_does_not_resurface() {
        let store = MemorySecretStore::default();
        store.seed(LEGACY_KEYCHAIN_SERVICE, "gemini", "old-key");
        set_secret_in(&store, "gemini", "new-key").unwrap();

        delete_secret_in(&store, "gemini").unwrap();

        assert_eq!(get_secret_in(&store, "gemini").unwrap(), None);
        assert_eq!(store.raw_get(SERVICE, "gemini"), None);
        assert_eq!(store.raw_get(LEGACY_KEYCHAIN_SERVICE, "gemini"), None);
    }
}
