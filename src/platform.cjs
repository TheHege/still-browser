function platformInfo(platform = process.platform) {
  const mac = platform === 'darwin';
  return {
    os: platform, mac, system: mac ? 'macOS' : 'Windows', authName: mac ? 'macOS' : 'Windows Hello',
    storageName: mac ? 'Связка ключей macOS' : 'Windows DPAPI',
    taskbarName: mac ? 'Dock' : 'панель задач', shortcutLabel: mac ? '⌘⌥S' : 'Ctrl+Alt+S',
    authDescription: mac ? 'Показ, копирование и заполнение сохранённого пароля каждый раз требуют системного подтверждения macOS. Доступный способ выбирает система: Touch ID или пароль учётной записи. Отмена и ошибки закрывают доступ. Открытый пароль скрывается через 20 секунд и при уходе из окна или вкладки.' : 'Показ, копирование и заполнение сохранённого пароля каждый раз требуют подтверждения Windows Hello — PIN, отпечатком или лицом. При отмене или недоступности проверки доступ закрыт. Открытый пароль скрывается через 20 секунд и при уходе из окна или вкладки.',
    passkeyDescription: mac ? 'Запросы WebAuthn обрабатывает Chromium. В этой предварительной сборке поддержка iCloud / Secure Enclave passkey не включена: для неё нужна отдельная подпись Apple с необходимыми разрешениями. Внешние FIDO2-ключи используют обычный WebAuthn; реальная работа на Mac ещё требует проверки.' : 'Запросы WebAuthn передаются Chromium и Windows. Системные ключи хранятся у выбранного в Windows поставщика, отдельно от паролей Still. Инкогнито не удаляет ключ, который ты явно создал в Windows.',
    captureReason: mac ? 'Современный ScreenCaptureKit в macOS может захватывать окно несмотря на защиту Electron. Исключение окна из захвата в этой сборке отключено.' : 'Исключение окна из захвата требует Windows 10 2004 или новее.'
  };
}
module.exports = { platformInfo };
