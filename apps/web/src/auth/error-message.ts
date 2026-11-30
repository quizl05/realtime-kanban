import { ApiError } from '../api/client';

/** Понятный текст ошибки входа / регистрации */
export function authErrorMessage(error: unknown): string {
  if (!(error instanceof ApiError))
    return 'Сервер недоступен. Проверьте подключение и попробуйте ещё раз.';
  switch (error.status) {
    case 400:
      return 'Проверьте поля формы: email должен быть корректным, пароль — от 8 до 128 символов.';
    case 401:
      return 'Неверный email или пароль.';
    case 409:
      return 'Этот email уже зарегистрирован.';
    case 429:
      return 'Слишком много попыток. Подождите минуту и попробуйте снова.';
    default:
      return 'Что-то пошло не так. Попробуйте ещё раз.';
  }
}
