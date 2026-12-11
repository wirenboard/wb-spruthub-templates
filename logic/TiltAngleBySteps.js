info = {
    name: "Наклон ламелей шагами",
    description: "Поворачивает ламели жалюзи короткими шагами привода: считает шаги до заданного угла и заново выставляет угол после каждой остановки шторы. Угол условный: положение ламелей привод не сообщает",
    version: "0.6",
    author: "Wiren Board",
    onStart: true,

    sourceServices: [HS.WindowCovering],
    sourceCharacteristics: [HC.TargetHorizontalTiltAngle, HC.PositionState, HC.C_TargetPositionState, HC.CurrentPosition, HC.TargetPosition],

    options: {
        Steps: {
            name: {
                en: "Steps for 90°",
                ru: "Шагов на 90°"
            },
            type: "Integer",
            value: 7
        },
        Delay: {
            name: {
                en: "Pause between steps, ms (not less than 500)",
                ru: "Пауза между шагами, мс (не меньше 500)"
            },
            type: "Integer",
            value: 500
        },
        DeadZone: {
            name: {
                en: "Position up to which the tilt is not applied",
                ru: "Позиция, до которой угол не выставляется"
            },
            type: "Integer",
            value: 10
        }
    },

    variables: {
        startTimer: undefined,   // пауза перед первым шагом
        stepTimer: undefined,    // шаги идут
        holdTimer: undefined,    // две секунды после шага
        verifyTimer: undefined,  // привод «поехал» во время шагов — ждём, отклик это или поездка
        commandTimer: undefined, // пришла команда шторе — ждём, поедет ли она
        remaining: 0,            // сколько шагов осталось, со знаком
        moving: false,           // штора едет
        runStart: 0,             // когда привод начал движение
        angleBefore: 0,          // ступень угла перед поездкой
        direction: 1,            // направление последней поездки
        lastPosition: undefined, // позиция после последней остановки
        seenPosition: undefined, // последнее значение позиции, которое видел сценарий
        commandTime: 0           // когда шторе пришла команда
    }
}

// Значение PositionState «стоит»
var STOPPED = 2;
// Пауза перед первым шагом, время «тишины» после шага и срок, за который отклик на шаг должен закончиться, мс
var START_DELAY = 1000;
var HOLD_TIME = 2000;
var VERIFY_TIME = 800;
// Поездка считается настоящей, если позиция изменилась хотя бы на столько или движение длилось дольше, мс
var REAL_MOVE_POSITION = 2;
var REAL_MOVE_TIME = 1500;
// Скачок позиции, по которому видно, что шторе задали новую позицию: привод едет плавно, на 1–2 за раз.
// Порог больше 6: шаблон округляет позицию у краёв (от 95 — до 100, до 5 — до 0), и шаг может дать скачок 94 -> 100
var POSITION_JUMP = 7;
// Сколько ждать начала движения после команды, мс
var COMMAND_WAIT = 1500;

function stepsCount(options) {
    return options.Steps > 0 ? options.Steps : 7;
}

// Градусы в ступени и обратно
function toSteps(angle, options) {
    return Math.round(angle * stepsCount(options) / 90);
}

function toAngle(steps, options) {
    return Math.round(steps * 90 / stepsCount(options));
}

function clearTask(task) {
    if (task != null) task.clear();
}

function position(service) {
    return service.getCharacteristic(HC.CurrentPosition).getValue();
}

// Остановить шаги; сколько их осталось, сохраняется в variables.remaining
function pauseSteps(variables) {
    clearTask(variables.startTimer);
    variables.startTimer = undefined;
    clearTask(variables.stepTimer);
    variables.stepTimer = undefined;
}

// Прервать начатую установку угла совсем
function stopSteps(variables) {
    pauseSteps(variables);
    variables.remaining = 0;
}

// Кнопки шага из шаблона: первый сервис-выключатель — «Шаг вверх», второй — «Шаг вниз».
// В шаблоне они сами выключаются через 0,1 с, а в топик привода уходит только включение
function stepButtons(service) {
    let services = service.getAccessory().getServices();
    let switches = [];
    for (let i = 0; i < services.length; i++)
        if (services[i].getType() == HS.Switch) switches.push(services[i]);
    if (switches.length < 2) return null;
    return {
        up: switches[0].getCharacteristic(HC.On),
        down: switches[1].getCharacteristic(HC.On)
    };
}

// Нажать кнопку шага: один шаг привода
function press(button) {
    if (button.getValue()) button.setValue(false);
    button.setValue(true);
}

// После шага привод коротко показывает «движение» — две секунды это не считается ходом шторы
function holdAfterStep(service, variables) {
    clearTask(variables.holdTimer);
    variables.holdTimer = setTimeout(function () {
        variables.holdTimer = undefined;
        if (!variables.moving && variables.startTimer == null && variables.stepTimer == null && variables.verifyTimer == null)
            variables.lastPosition = position(service);
    }, HOLD_TIME);
}

// Делать оставшиеся шаги с паузой между ними
function runSteps(service, variables, options) {
    pauseSteps(variables);
    if (variables.remaining == 0) return;

    let buttons = stepButtons(service);
    if (buttons == null) {
        log.warn("Наклон ламелей: у {} нет выключателей шага", service.getAccessory());
        variables.remaining = 0;
        return;
    }
    let current = service.getCharacteristic(HC.CurrentHorizontalTiltAngle);

    variables.stepTimer = setInterval(function () {
        if (variables.remaining == 0) {
            pauseSteps(variables);
            return;
        }
        let increment = variables.remaining > 0 ? 1 : -1;
        let up = (increment > 0) == (variables.direction > 0);
        holdAfterStep(service, variables);
        current.setValue(toAngle(toSteps(current.getValue(), options) + increment, options));
        press(up ? buttons.up : buttons.down);
        variables.remaining -= increment;
        if (variables.remaining == 0) pauseSteps(variables);
    }, Math.max(options.Delay, 500));
}

// Сделать нужное число шагов: положительное — увеличить угол, отрицательное — уменьшить
function setAngle(service, steps, variables, options) {
    stopSteps(variables);
    if (steps == 0) return;

    let pos = position(service);
    if (pos == null || pos <= options.DeadZone) return;

    variables.remaining = steps;
    variables.startTimer = setTimeout(function () {
        variables.startTimer = undefined;
        variables.commandTime = 0;
        runSteps(service, variables, options);
    }, START_DELAY);
}

// Шторе пришла команда: шаги прерываются сразу, иначе очередной шаг её отменит.
// Если штора так и не поехала, угол доводится до целевого
function onCommand(service, variables, options) {
    stopSteps(variables);
    clearTask(variables.holdTimer);
    variables.holdTimer = undefined;
    clearTask(variables.verifyTimer);
    variables.verifyTimer = undefined;
    variables.commandTime = Date.now();

    clearTask(variables.commandTimer);
    variables.commandTimer = setTimeout(function () {
        variables.commandTimer = undefined;
        if (variables.moving) return;
        let current = service.getCharacteristic(HC.CurrentHorizontalTiltAngle);
        let target = service.getCharacteristic(HC.TargetHorizontalTiltAngle);
        setAngle(service, toSteps(target.getValue(), options) - toSteps(current.getValue(), options), variables, options);
    }, COMMAND_WAIT);
}

// Штора поехала: шаги отменяются, текущий угол сбрасывается
function beginMove(service, variables, options) {
    let current = service.getCharacteristic(HC.CurrentHorizontalTiltAngle);
    clearTask(variables.commandTimer);
    variables.commandTimer = undefined;
    stopSteps(variables);
    variables.moving = true;
    variables.angleBefore = toSteps(current.getValue(), options);
    current.setValue(0);
}

function onRunning(service, variables, options) {
    if (variables.moving || variables.verifyTimer != null) return;
    variables.runStart = Date.now();

    let busy = variables.startTimer != null || variables.stepTimer != null || variables.holdTimer != null;
    let commanded = variables.commandTime > 0 && Date.now() - variables.commandTime < 3000;
    if (busy && !commanded) {
        // Скорее всего, это отклик привода на наш шаг. Шаги приостанавливаем: если привод не остановится сам,
        // значит, штору повели командой со стороны, и очередной шаг её бы отменил
        pauseSteps(variables);
        variables.verifyTimer = setTimeout(function () {
            variables.verifyTimer = undefined;
            beginMove(service, variables, options);
        }, VERIFY_TIME);
        return;
    }
    beginMove(service, variables, options);
}

function onStopped(service, variables, options) {
    let current = service.getCharacteristic(HC.CurrentHorizontalTiltAngle);
    let target = service.getCharacteristic(HC.TargetHorizontalTiltAngle);

    // Отклик на шаг закончился — продолжаем шаги
    if (variables.verifyTimer != null) {
        clearTask(variables.verifyTimer);
        variables.verifyTimer = undefined;
        runSteps(service, variables, options);
        return;
    }

    if (!variables.moving) {
        if (variables.lastPosition == null) variables.lastPosition = position(service);
        return;
    }
    variables.moving = false;

    let pos = position(service);
    let real = variables.lastPosition == null
        || Math.abs(pos - variables.lastPosition) >= REAL_MOVE_POSITION
        || Date.now() - variables.runStart >= REAL_MOVE_TIME;

    if (!real) {
        // Привод дёрнулся и встал на месте: это не поездка, угол остался прежним — дошагиваем разницу
        current.setValue(toAngle(variables.angleBefore, options));
        setAngle(service, toSteps(target.getValue(), options) - variables.angleBefore, variables, options);
        return;
    }

    // Штора остановилась после поездки — выставляем целевой угол заново
    if (variables.lastPosition != null && pos != variables.lastPosition)
        variables.direction = pos > variables.lastPosition ? 1 : -1;
    variables.lastPosition = pos;
    setAngle(service, toSteps(target.getValue(), options), variables, options);
}

function trigger(source, value, variables, options, context) {
    let service = source.getService();
    let type = source.getType();
    let current = service.getCharacteristic(HC.CurrentHorizontalTiltAngle);
    let target = service.getCharacteristic(HC.TargetHorizontalTiltAngle);
    if (current == null || target == null) return;

    // Команда «открыть / закрыть / стоп» из Sprut.hub
    if (type == HC.C_TargetPositionState) {
        onCommand(service, variables, options);
        return;
    }

    // Новая позиция: её задали в Sprut.hub или со стороны контроллера (он сразу публикует заданное значение)
    if (type == HC.CurrentPosition || type == HC.TargetPosition) {
        let seen = variables.seenPosition;
        variables.seenPosition = value;
        if (seen != null && !variables.moving && Math.abs(value - seen) >= POSITION_JUMP)
            onCommand(service, variables, options);
        return;
    }

    if (type == HC.PositionState) {
        if (value != STOPPED) onRunning(service, variables, options);
        else onStopped(service, variables, options);
        return;
    }

    // Целевой угол поменяли на стоящей шторе — дошагиваем разницу
    if (type == HC.TargetHorizontalTiltAngle) {
        let steps = toSteps(value, options);
        clearTask(variables.commandTimer);
        variables.commandTimer = undefined;
        if (!variables.moving)
            setAngle(service, steps - toSteps(current.getValue(), options), variables, options);
        // Показываем угол той ступени, до которой он округлён
        if (toAngle(steps, options) != value) target.setValue(toAngle(steps, options));
    }
}
