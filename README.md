# Segmentación de instrucciones en RISC-V

Simulador del cauce de 5 etapas de RISC-V para aprender cómo funciona la segmentación de instrucciones, qué riesgos aparecen y cómo se resuelven, incluidas la ejecución superescalar de 2 vías y la fuera de orden.

Enlace: https://cauce-riscv.github.io/

## El cauce

| Etapa | Qué hace |
|---|---|
| IF | Captar la instrucción de memoria y calcular PC + 4 |
| ID | Decodificar la instrucción y leer los registros |
| EX | Operar en la ALU o calcular una dirección |
| MEM | Leer (`lw`) o escribir (`sw`) un dato en memoria |
| WB | Escribir el resultado en el registro destino |

## Qué se puede hacer

- Avanzar ciclo a ciclo (con las flechas del teclado) o reproducir (barra espaciadora), en tres velocidades.
- Ver el **código coloreado por etapa**: cada línea se pinta con el color de la etapa en la que está su instrucción.
- Poner **puntos de parada** tocando el círculo de una línea: «Reproducir» se detiene cuando esa instrucción entra en IF.
- Ver en cada etapa **qué hace la instrucción y con qué valores** (por ejemplo `5 + 3 = 8`, `lee mem[0] → 10`, `x1 ← 8`).
- Ver el diagrama del cauce con la misma notación de los prácticos: `(ID)` para una burbuja, `--` para una instrucción que todavía no pudo ser captada y `✗` para una instrucción anulada.
- Leer en cada ciclo qué riesgo aparece y por qué.
- Cambiar cuatro opciones y comparar:
  - **Memoria:** Von Neumann (una sola) o Harvard (instrucciones y datos por separado).
  - **Adelantamiento:** sí o no.
  - **El salto se resuelve en:** EX o ID.
  - **Predicción de saltos:** siempre «no se toma», o un **BTB de 1 bit** que recuerda qué hizo cada salto la última vez y a dónde saltó. Con el BTB se ve su tabla, ciclo a ciclo.
  - **Ejecución:** en orden, **superescalar de 2 vías** o **fuera de orden**. Superescalar, el dibujo muestra dos lugares por etapa y las dos vías de EX: la vía A, con la ALU, la memoria y los saltos, y la vía B, con la ALU y la unidad de multiplicar y dividir; la tabla marca cada EX con su vía (EX·A o EX·B). Fuera de orden, el dibujo muestra la **ventana** de instrucciones que esperan sus datos, la ALU y la unidad de multiplicar y dividir por separado, y las instrucciones que ya terminaron y esperan su turno para guardarse en el orden del programa.
- Escribir tu propio programa y compartirlo con el botón **🔗 Compartir**: copia un enlace con el programa y las opciones (`?prog=...&mem=H&fwd=1&br=EX&pred=NT&ooo=0&ss=0`).
- **🎯 Modo práctica:** antes de cada ciclo, el simulador pregunta qué va a pasar (nada, riesgo estructural, riesgo de datos, adelantamiento o salto tomado) y cuenta los aciertos.
- **Comparar las soluciones:** una tabla corre el mismo programa con las 16 combinaciones de opciones (8 en orden, 4 superescalares y 4 fuera de orden) y muestra ciclos, CPI, burbujas e instrucciones anuladas; la mejor queda en verde y «Usar» la abre ciclo a ciclo.
- Ver en el dibujo del cauce los registros de segmentación (IF/ID, ID/EX, EX/MEM, MEM/WB), la flecha de **adelantamiento** y, en el ciclo en que se detecta un riesgo de datos, una flecha punteada naranja que explica por qué el dato no llega a tiempo a ID. Si el salto se resuelve en ID, una flecha verde muestra el dato que llega desde EX/MEM al comparador del salto.
- Tocar un ciclo del diagrama para ir directo a él. Al pasar el mouse por una burbuja, dice qué dato espera.
- Elegir tema claro u oscuro (el claro se ve mejor en el proyector).

## Ejemplos

Cada ejemplo se puede abrir directo con `?ejemplo=`, por ejemplo https://cauce-riscv.github.io/?ejemplo=cargauso:

| Enlace | Qué muestra |
|---|---|
| `?ejemplo=estructural` | Riesgo estructural: `lw` en MEM y la captación en IF chocan en la memoria única |
| `?ejemplo=harvard` | Solución: memoria Harvard |
| `?ejemplo=datos` | Riesgo de datos sin adelantamiento: 2 burbujas |
| `?ejemplo=adelantamiento` | Solución: adelantamiento, sin burbujas |
| `?ejemplo=cargauso` | Riesgo de carga-uso: con adelantamiento igual hace falta 1 burbuja |
| `?ejemplo=reordenar` | Solución: reordenar el código |
| `?ejemplo=control` | Riesgo de control: el salto se resuelve en EX y se anulan 2 instrucciones |
| `?ejemplo=saltoid` | Solución: resolver el salto en ID, se anula 1 |
| `?ejemplo=desafio` | Carga-uso y adelantamientos en el mismo programa |
| `?ejemplo=bucle` | Un bucle: cada vuelta paga el salto. Con el salto en ID tarda más (19 ciclos contra 18): `bne` necesita x1 en ID y `addi x1` recién lo calcula, así que hay 1 burbuja por vuelta |
| `?ejemplo=bucleord` | Solución: el mismo bucle reordenado, con `addi x1` al principio. Con el salto en ID tarda 16 ciclos, sin burbujas |
| `?ejemplo=prediccion` | Solución: un BTB de 1 bit en un bucle de 5 vueltas; solo falla en la primera y en la última |
| `?ejemplo=division` | Una división de 4 ciclos, en orden: `sub`, `and` y `or` esperan detrás de `add`, aunque no dependen de nadie. 12 ciclos |
| `?ejemplo=funcion` | Funciones: `cuadruple` llama dos veces a `doble`, así que guarda `ra` en la pila antes de llamar y lo recupera antes de volver. Termina con `a0` = 12 y `ra` guardado en mem[60]: 33 ciclos con el salto en EX y 27 en ID |
| `?ejemplo=sinpila` | La misma función sin guardar `ra`: la segunda llamada a `doble` pisa la vuelta a `main`, y `ret` salta a sí mismo para siempre (el simulador corta a los 120 ciclos) |
| `?ejemplo=fueradeorden` | Solución: ejecución fuera de orden. `sub` y `and` se adelantan mientras la división trabaja, y los resultados se guardan en orden: 10 ciclos |
| `?ejemplo=enorden2` | Siete instrucciones en el cauce de una vía: 11 ciclos |
| `?ejemplo=superescalar` | Las mismas, en un superescalar de 2 vías: las que no dependen entre sí entran juntas a EX. El segundo `lw` espera porque solo la vía A llega a la memoria, y `sw` espera porque necesita el resultado de la de al lado: 9 ciclos |

El ejemplo de la división es el del episodio 12 de *Arquitectura para programadores*. El video no dibuja la etapa MEM, así que ahí cada instrucción tarda un ciclo menos (11 contra 9); la diferencia es la misma.

## Programas

Instrucciones: `add sub and or xor slt mul div rem addi lw sw beq bne jal jalr nop`, y las formas cortas `j destino` (`jal x0, destino`), `call destino` (`jal ra, destino`) y `ret` (`jalr x0, 0(ra)`). Los registros se nombran `x0` a `x31` o con su nombre de la convención de llamadas (`zero`, `ra`, `sp`, `a0`…`a7`, `t0`…, `s0`…). `mul` tarda 2 ciclos en EX, y `div` y `rem`, 4 (como en RISC-V, dividir por 0 da −1).

```
.init x4=7, x5=7, mem[0]=10   # valores iniciales (los demás empiezan en 0)
      lw   x1, 0(x2)
      beq  x4, x5, fin
      addi x6, x6, 1
fin:  or   x11, x12, x13
```

## Supuestos

- Cada etapa dura 1 ciclo de reloj y se capta como máximo una instrucción por ciclo, en orden.
- El banco de registros se escribe en la primera mitad del ciclo (WB) y se lee en la segunda (ID).
- Dos instrucciones no pueden estar en la misma etapa en el mismo ciclo. Si una se detiene, las que vienen detrás también.
- Se predice que los saltos no se toman, salvo con el BTB de 1 bit, que se consulta en IF y se actualiza cuando el salto se resuelve.
- Para simplificar, `sw` necesita sus dos registros al llegar a EX.
- `jal` y `jalr` saltan siempre y guardan PC + 4 en su registro de destino. Se resuelven donde se resuelven los saltos (EX o ID). El BTB guarda también el destino: si `ret` vuelve a un lugar distinto que la vez anterior, la predicción falla (los procesadores reales usan además una pila de direcciones de retorno, que acá no está).
- `mul`, `div` y `rem` usan una sola unidad, que no acepta otra operación hasta terminar. En orden, mientras siguen en EX, todo lo de atrás espera.
- Fuera de orden:
  - Se capta y se decodifica una instrucción por ciclo, en orden, a una ventana de hasta 8.
  - En cada ciclo entra a EX la instrucción más vieja que tenga sus datos, en cada unidad: una ALU y una de multiplicar y dividir.
  - Con adelantamiento, un resultado sirve al ciclo siguiente; sin adelantamiento, hay que esperar a que se guarde.
  - Todas pasan por MEM, para comparar con el cauce en orden.
  - Se guardan (WB) hasta 2 resultados por ciclo, en el orden del programa.
  - Un `lw` espera a que se guarden los `sw` anteriores, y `sw` escribe la memoria al guardarse.
  - El salto se resuelve en EX; si la predicción falla, se anulan todas las instrucciones que vienen después.
- Superescalar de 2 vías:
  - Se captan, decodifican, ejecutan y guardan hasta 2 instrucciones por ciclo, en orden: ninguna pasa a una etapa más adelantada que una anterior.
  - Vía A: ALU, memoria (`lw`, `sw`) y saltos. Vía B: ALU y la unidad de multiplicar y dividir. Si una sirve para las dos vías, deja libre la que necesita la de al lado.
  - Dos instrucciones que dependen entre sí no entran juntas a EX; con adelantamiento, la segunda entra al ciclo siguiente.
  - Un salto que el BTB predice tomado corta la captación de ese ciclo. El salto se resuelve en EX.
  - Sin ningún riesgo, n instrucciones tardan n ÷ 2 + 4 ciclos (redondeando hacia arriba).

## Ideas tomadas de otros simuladores

- **WinMIPS64 y WinDLX:** el código coloreado por etapa, el BTB y las estadísticas de detenciones.
- **Ripes:** los valores que pasan por cada etapa.
- **WinMIPS64 y los simuladores de Tomasulo:** las unidades de varios ciclos y la ventana de instrucciones que esperan sus datos.
- **MARS y EduMIPS64:** los puntos de parada y la velocidad de ejecución.

## Bibliografía

- John L. Hennessy y David A. Patterson. *Computer Architecture: A Quantitative Approach*, 5.ª ed. Apéndice C: «Pipelining: Basic and Intermediate Concepts».
- William Stallings. *Organización y Arquitectura de Computadores*, 7.ª ed. Capítulo 12.4: «Segmentación de instrucciones».

## Archivos

- `index.html`: la interfaz.
- `core.js`: el ensamblador y la simulación ciclo a ciclo.
- `test.js`: compara el simulador con las respuestas de los ejercicios (`node test.js`).
