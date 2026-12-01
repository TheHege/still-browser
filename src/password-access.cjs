async function readProtectedPassword(api, id, action, validate = () => {}) {
  if (typeof id !== 'string' || !api.auth || typeof api.auth.verify !== 'function') throw new Error('Системная проверка недоступна. Доступ к паролю закрыт.');
  const context = api.passwordContext();
  const record = (await api.store.listPasswords()).find(item => item.id === id);
  if (!record) throw new Error('Запись не найдена');
  if (!api.passwordContextValid(context)) throw new Error('Окно или вкладка изменились. Повтори действие.');
  validate();
  if (await api.auth.verify('Still: ' + action + ' пароль для ' + record.origin) !== true) throw new Error('Системная проверка не подтверждена. Пароль остаётся скрытым.');
  if (!api.passwordContextValid(context)) throw new Error('Окно или вкладка изменились. Повтори действие.');
  validate();
  const secret = await api.store.password(id);
  if (!secret || secret.origin !== record.origin || secret.updatedAt !== record.updatedAt) throw new Error('Запись изменилась. Повтори действие.');
  if (!api.passwordContextValid(context)) throw new Error('Окно или вкладка изменились. Повтори действие.');
  validate();
  return secret;
}
module.exports = { readProtectedPassword };
