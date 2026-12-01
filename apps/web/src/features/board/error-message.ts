import { ApiError } from '../../api/client';

/** 404 и 400 (некорректный id в адресе) для пользователя означают одно: такой доски нет */
export function isNotFound(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 404 || error.status === 400);
}

/** Понятный текст ошибки при работе с доской */
export function boardErrorMessage(error: unknown): string {
  if (!(error instanceof ApiError))
    return 'Сервер недоступен. Проверьте подключение и попробуйте ещё раз.';
  switch (error.status) {
    case 400:
      return 'Название должно быть от 1 до 200 символов.';
    case 403:
      return 'У вас нет прав на изменение этой доски.';
    case 404:
      return 'Не найдено: возможно, это уже удалили. Обновите страницу.';
    case 409:
      return 'Доску успели изменить. Обновите страницу и попробуйте снова.';
    default:
      return 'Что-то пошло не так. Попробуйте ещё раз.';
  }
}

/** Почему не удалось перенести карточку и что стало с ней на экране */
export function moveErrorMessage(error: unknown): string {
  if (!(error instanceof ApiError))
    return 'Не удалось перенести карточку: сервер недоступен. Карточка вернулась на место.';
  switch (error.status) {
    case 403:
      return 'У вас нет прав на изменение этой доски, карточка вернулась на место.';
    case 404:
      return 'Карточку или колонку уже удалили. Загрузили актуальную доску.';
    case 409:
      return 'Пока вы переносили карточку, доску изменили. Загрузили актуальный порядок, попробуйте ещё раз.';
    default:
      return 'Не удалось перенести карточку, она вернулась на место. Попробуйте ещё раз.';
  }
}
