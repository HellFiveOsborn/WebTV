package com.webtv.win32

import com.sun.jna.Callback
import com.sun.jna.CallbackReference
import com.sun.jna.Function
import com.sun.jna.Memory
import com.sun.jna.Native
import com.sun.jna.Pointer

/**
 * Interop COM mínimo (via JNA) para as interfaces do WebView2.
 *
 * O WebView2 é 100% COM: o `ICoreWebView2Environment`, o `ICoreWebView2`,
 * os *event handlers* e os *completion handlers* são interfaces COM com
 * vtable. Como não há binding JVM oficial, chamamos a vtable na mão:
 *
 *  - `ComPtr` embrulha um ponteiro de interface e sabe chamar um método
 *    pelo índice da vtable (`IUnknown` ocupa os slots 0..2, então o primeiro
 *    método da interface é o slot 3);
 *  - `ComObject` monta um objeto COM **do lado do host** (os *handlers* que
 *    o WebView2 chama de volta), com `QueryInterface`/`AddRef`/`Release`
 *    reais e o método `Invoke` da interface.
 *
 * Os índices de vtable vieram do header oficial `WebView2.h` (SDK 1.0.4370.26)
 * e estão documentados em `webview2/WebView2Vtable.kt`.
 */

/** Códigos HRESULT usados no interop. */
object HResult {
    const val S_OK = 0
    const val S_FALSE = 1
    const val E_NOTIMPL = -2147467263
    const val E_NOINTERFACE = -2147467262
    const val E_POINTER = -2147266784
    const val E_FAIL = -2147460259
    const val E_INVALIDARG = -2147024809
    const val E_OUTOFMEMORY = -2147024882
}

/**
 * GUID/IID de 16 bytes.
 *
 * A memória de um GUID usa *little-endian* nos 3 primeiros campos (Data1,
 * Data2, Data3) e bytes crus nos 8 últimos - por isso o parse não é um
 * "hex dump" simples.
 */
class Guid private constructor(private val bytes: ByteArray) {

    /** Escreve o GUID na memória e devolve o ponteiro (para `QueryInterface`). */
    fun toPointer(): Pointer {
        val memory = Memory(SIZE.toLong())
        memory.write(0L, bytes, 0, SIZE)
        return memory
    }

    /** true se o ponteiro recebido em `QueryInterface` é este GUID. */
    fun matches(other: Pointer?): Boolean {
        if (other == null) return false
        return try {
            val candidate = ByteArray(SIZE)
            other.read(0L, candidate, 0, SIZE)
            bytes.contentEquals(candidate)
        } catch (_: Throwable) {
            false
        }
    }

    override fun equals(other: Any?): Boolean = other is Guid && bytes.contentEquals(other.bytes)

    override fun hashCode(): Int = bytes.contentHashCode()

    override fun toString(): String = bytes.joinToString("") { "%02x".format(it) }

    companion object {
        const val SIZE = 16

        /** `IUnknown` - qualquer interface COM aceita este IID. */
        val IUNKNOWN: Guid = parse("00000000-0000-0000-C000-000000000046")

        /** Le um GUID de um ponteiro (para diagnostico). */
        fun of(pointer: Pointer): Guid {
            val bytes = ByteArray(SIZE)
            pointer.read(0L, bytes, 0, SIZE)
            return Guid(bytes)
        }

        /** Converte `76eceacb-0462-4d94-ac83-423a6793775e` em bytes COM. */
        fun parse(text: String): Guid {
            val clean = text.replace("-", "").replace("{", "").replace("}", "")
            require(clean.length == 32) { "GUID invalido: $text" }
            val data1 = clean.substring(0, 8).toLong(16).toInt()
            val data2 = clean.substring(8, 12).toLong(16).toInt()
            val data3 = clean.substring(12, 16).toLong(16).toInt()
            val bytes = ByteArray(SIZE)
            writeLittleEndian(bytes, 0, data1, 4)
            writeLittleEndian(bytes, 4, data2, 2)
            writeLittleEndian(bytes, 6, data3, 2)
            val tail = clean.substring(16)
            for (i in 0 until 8) {
                bytes[8 + i] = tail.substring(i * 2, i * 2 + 2).toInt(16).toByte()
            }
            return Guid(bytes)
        }

        private fun writeLittleEndian(target: ByteArray, offset: Int, value: Int, size: Int) {
            for (i in 0 until size) {
                target[offset + i] = ((value shr (8 * i)) and 0xFF).toByte()
            }
        }
    }
}

/**
 * Ponteiro para uma interface COM.
 *
 * `call(index, ...)` chama o método pelo índice da vtable: o índice já é
 * "global" (slot 3 = primeiro método da interface, porque `IUnknown` usa
 * 0..2).
 */
class ComPtr(val pointer: Pointer) {

    /** Ponteiro do método na vtable. */
    fun methodPointer(index: Int): Pointer =
        pointer.getPointer(0).getPointer((index * Native.POINTER_SIZE).toLong())

    // Metodos de vtable COM usam `__stdcall` (no x64 do Windows a convencao
    // e unica, mas manter o contrato correto evita surpresas).
    private fun function(index: Int): Function =
        Function.getFunction(methodPointer(index), Function.ALT_CONVENTION)

    /**
     * Monta a lista de argumentos de uma chamada COM.
     *
     * O **primeiro** argumento de qualquer método de vtable é o próprio
     * ponteiro da interface (`this`). Sem ele o código nativo desreferencia
     * lixo e o processo morre com "Invalid memory access".
     */
    private fun arguments(args: Array<out Any?>): Array<Any?> =
        arrayOf<Any?>(pointer, *args)

    /** Chama o método e devolve o HRESULT. */
    fun call(index: Int, vararg args: Any?): Int =
        function(index).invoke(Integer.TYPE, arguments(args)) as Int

    /** Chama um método que não retorna valor (`returnType = null` = void no JNA). */
    fun callVoid(index: Int, vararg args: Any?) {
        function(index).invoke(null, arguments(args))
    }

    /** Chama o método e devolve o ponteiro de retorno. */
    fun callPointer(index: Int, vararg args: Any?): Pointer? =
        function(index).invoke(Pointer::class.java, arguments(args)) as Pointer?

    /** Libera a referência COM (`IUnknown::Release`). */
    fun release() {
        try {
            callVoid(2)
        } catch (_: Throwable) {
        }
    }
}

/* ------------------------------------------------------------------ *
 * Callbacks COM (um método público por interface - exigência do JNA)
 * ------------------------------------------------------------------ */

/** `QueryInterface(THIS*, REFIID, void**)`. */
interface QueryInterfaceCallback : Callback {
    fun call(self: Pointer?, iid: Pointer?, result: Pointer?): Int
}

/** `AddRef(THIS*)`. */
interface AddRefCallback : Callback {
    fun call(self: Pointer?): Int
}

/** `Release(THIS*)`. */
interface ReleaseCallback : Callback {
    fun call(self: Pointer?): Int
}

/** `Invoke(THIS*, HRESULT, T1)` - completion handlers com 1 ponteiro. */
interface InvokeOneCallback : Callback {
    fun call(self: Pointer?, errorCode: Int, arg1: Pointer?): Int
}

/**
 * `Invoke(THIS*, T1, T2)` - **event handlers** do WebView2.
 *
 * ## Atenção: a assinatura é diferente dos completion handlers!
 *
 * As interfaces de evento (`ICoreWebView2NavigationStartingEventHandler`,
 * `ICoreWebView2WebMessageReceivedEventHandler`, ...) usam:
 *
 * ```c
 * HRESULT Invoke(ICoreWebView2* sender, ICoreWebView2...EventArgs* args);
 * ```
 *
 * Ou seja, **não existe `HRESULT errorCode`** - são apenas 2 ponteiros.
 * Usar a assinatura do completion handler (com `errorCode`) faz o JNA ler
 * um registrador que o código nativo não preencheu: o ponteiro de `args`
 * vira lixo e o dereference derruba o processo do navegador.
 */
interface InvokeEventCallback : Callback {
    fun call(self: Pointer?, sender: Pointer?, args: Pointer?): Int
}

/** Getter COM que escreve um ponteiro de saída (`LPWSTR*`, `BOOL*`, ...). */
interface OutSlotCallback : Callback {
    fun call(self: Pointer?, slot: Pointer?): Int
}

/** Setter COM que recebe uma string wide (`LPCWSTR`). */
interface InWideStringCallback : Callback {
    fun call(self: Pointer?, value: Pointer?): Int
}

/** Setter COM que recebe um inteiro de 32 bits (`BOOL`, `INT`). */
interface InIntCallback : Callback {
    fun call(self: Pointer?, value: Int): Int
}

/**
 * Objeto COM criado pelo host (implementa `IUnknown` + os métodos da
 * interface). É o que o WebView2 chama de volta.
 *
 * ## ciclo de vida (importante!)
 *
 * O lado nativo guarda o ponteiro e pode chamar o objeto **a qualquer
 * momento** (inclusive de outra thread). O JNA libera o trampoline do
 * `Callback` e a memoria do `Memory` quando o objeto Java e coletado pelo
 * GC - se isso acontecer, o codigo nativo chama memoria liberada e o
 * processo morre com "Invalid memory access".
 *
 * Por isso todo `ComObject` fica registrado em [live] ate o lado nativo
 * liberar a ultima referencia (`Release`).
 *
 * @param iid IID da interface implementada.
 * @param methods callbacks dos métodos da interface, na ordem da vtable
 *   (o primeiro método é o slot 3).
 */
class ComObject(
    val iid: Guid,
    methods: List<Callback>,
    private val onRelease: (() -> Unit)? = null,
) {

    private val vtable = Memory(Native.POINTER_SIZE.toLong() * (3 + methods.size))
    private val callbacks = mutableListOf<Callback>()

    /** Ponteiro do objeto (passado para o WebView2). */
    val pointer: Pointer = Memory(Native.POINTER_SIZE.toLong() * 2)

    @Volatile
    private var refCount = 1

    init {
        pointer.setPointer(0, vtable)
        pointer.setInt(Native.POINTER_SIZE.toLong(), 1)

        register(0, object : QueryInterfaceCallback {
            override fun call(self: Pointer?, requested: Pointer?, result: Pointer?): Int {
                return try {
                    if (result == null) return HResult.E_POINTER
                    val known = iid.matches(requested) || Guid.IUNKNOWN.matches(requested)
                    if (known) {
                        // COM exige AddRef ao devolver um ponteiro novo.
                        synchronized(this@ComObject) { ++refCount }
                        result.setPointer(0, self)
                        HResult.S_OK
                    } else {
                        result.setPointer(0, null)
                        HResult.E_NOINTERFACE
                    }
                } catch (_: Throwable) {
                    HResult.E_FAIL
                }
            }
        })

        register(1, object : AddRefCallback {
            override fun call(self: Pointer?): Int = synchronized(this) { ++refCount }
        })

        register(2, object : ReleaseCallback {
            override fun call(self: Pointer?): Int {
                // O objeto **nao** e removido de [live] aqui: o runtime do
                // WebView2 continua usando o options object (e os handlers)
                // depois do Release - liberar a memoria do vtable nesse
                // momento causa "Invalid memory access" dentro do codigo
                // nativo. Sao poucos objetos por app, o "leak" e irrelevante.
                val remaining = synchronized(this) {
                    if (refCount > 0) --refCount
                    refCount
                }
                if (remaining == 0) onRelease?.invoke()
                return remaining
            }
        })

        methods.forEachIndexed { index, callback -> register(3 + index, callback) }

        // Mantem o objeto (vtable + trampolines) vivo enquanto o lado nativo
        // puder chama-lo.
        live.add(this)
    }

    private fun register(slot: Int, callback: Callback) {
        callbacks.add(callback)
        // O offset e em BYTES: cada slot da vtable ocupa POINTER_SIZE bytes.
        vtable.setPointer(
            slot.toLong() * Native.POINTER_SIZE.toLong(),
            CallbackReference.getFunctionPointer(callback),
        )
    }

    /** Impede o GC de coletar os callbacks enquanto o objeto COM vive. */
    fun keepAlive() {
        // Os callbacks ficam referenciados pela lista; o metodo existe para
        // deixar a intencao explicita nos pontos de uso.
    }

    companion object {
        /**
         * Objetos COM vivos.
         *
         * Sem isso o GC pode liberar o `Memory` do vtable e os trampolines
         * do JNA enquanto o codigo nativo ainda usa o ponteiro.
         */
        private val live = java.util.Collections.synchronizedList(ArrayList<ComObject>())
    }
}
